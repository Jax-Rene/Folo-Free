#!/usr/bin/env python3
"""Check actual public artifacts before changing the draft release."""
import argparse
import os
import plistlib
import re
import stat
import subprocess
import sys
import zipfile
from pathlib import Path
from xml.parsers.expat import ExpatError

PLIST = "Folo Free.app/Contents/Info.plist"
MAX_PLIST_BYTES = 1024 * 1024


class AaptError(subprocess.CalledProcessError):
    """Sanitized aapt failure that omits local paths and raw tool output."""

    def __init__(self, returncode, summary=""):
        super().__init__(returncode, "aapt")
        self.summary = summary

    def __str__(self):
        base = f"aapt exited with status {self.returncode}"
        return f"{base}: {self.summary}" if self.summary else base


def summarize_aapt_error(output):
    """Only report known diagnostics. Never echo arbitrary tool output or paths."""
    text = str(output or "").lower()
    for reason in ("dump failed", "error opening archive", "invalid apk", "no androidmanifest.xml",
                   "permission denied", "not a valid zip", "no such file or directory"):
        if reason in text:
            return reason
    return "could not read APK metadata"


def check_artifact(platform, identity, expected_id, version, expected_version, build):
    if identity != expected_id:
        raise ValueError(f"{platform}: expected identifier {expected_id}, got {identity!r}")
    if version != expected_version:
        raise ValueError(f"{platform}: expected version {expected_version}, got {version!r}")
    if not isinstance(build, str) or not re.fullmatch(r"[1-9][0-9]*", build):
        raise ValueError(f"{platform}: invalid build number {build!r}")


def read_info(archive):
    with zipfile.ZipFile(archive) as bundle:
        files = [entry for entry in bundle.infolist() if entry.filename == PLIST]
        if len(files) != 1:
            raise ValueError(f"Expected exactly one {PLIST}")
        entry = files[0]
        if (stat.S_IFMT(entry.external_attr >> 16) not in (0, stat.S_IFREG)
                or not 0 < entry.file_size <= MAX_PLIST_BYTES):
            raise ValueError("Invalid macOS Info.plist entry")
        # Bound decompression even if zip metadata underreports file_size.
        with bundle.open(entry) as stream:
            data = stream.read(MAX_PLIST_BYTES + 1)
        if not 0 < len(data) <= MAX_PLIST_BYTES:
            raise ValueError("Invalid macOS Info.plist size")
        info = plistlib.loads(data)
        if not isinstance(info, dict):
            raise ValueError("Invalid macOS Info.plist contents")
        return info


def read_package(apk):
    home = Path(os.environ.get("ANDROID_HOME") or Path.home() / "Library/Android/sdk")
    aapt = home / "build-tools/36.0.0/aapt"
    try:
        result = subprocess.run([aapt, "dump", "badging", apk], check=True,
                                capture_output=True, text=True, timeout=30)
    except subprocess.CalledProcessError as exc:
        summary = summarize_aapt_error(exc.stderr or exc.output)
        raise AaptError(exc.returncode, summary) from None
    except subprocess.TimeoutExpired as exc:
        raise subprocess.TimeoutExpired("aapt", exc.timeout) from None
    except OSError as exc:
        raise OSError(exc.errno, "Unable to run aapt") from None
    lines = [line for line in result.stdout.splitlines() if line.startswith("package:")]
    if len(lines) != 1:
        raise ValueError("Expected one aapt package line")
    fields = re.findall(r"(?:^|\s)(\w+)='([^']*)'(?=\s|$)", lines[0])
    if len(dict(fields)) != len(fields):
        raise ValueError("Duplicate aapt package field")
    return dict(fields)


def verify(tag, macos_zip, apk):
    if not re.fullmatch(r"v(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}", tag):
        raise ValueError("Expected a stable vX.Y.Z tag")
    version = tag[1:]
    info = read_info(macos_zip)
    check_artifact("macOS", info.get("CFBundleIdentifier"), "io.github.folo-free.reader",
                   info.get("CFBundleShortVersionString"), version, info.get("CFBundleVersion"))
    package = read_package(apk)
    check_artifact("Android", package.get("name"), "dev.jaxrene.folofree",
                   package.get("versionName"), version, package.get("versionCode"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tag", required=True)
    parser.add_argument("--macos-zip", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    args = parser.parse_args()
    try:
        verify(args.tag, args.macos_zip, args.apk)
    except (OSError, ValueError, zipfile.BadZipFile, plistlib.InvalidFileException,
            ExpatError, subprocess.SubprocessError) as exc:
        sys.exit(f"Release verification failed: {exc}")
    print(f"macOS and Android artifacts match {args.tag}")
