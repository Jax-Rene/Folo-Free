"""Exercise the release gate without real APKs or signing material."""
import os
import plistlib
import runpy
import stat
import struct
import subprocess
import tempfile
import unittest
import warnings
import zipfile
from pathlib import Path
from unittest.mock import patch

gate = runpy.run_path(str(Path(__file__).resolve().parents[1] / "verify-release.py"))
BADGING = "package: versionCode='7' versionName='1.1.3' name='dev.jaxrene.folofree'"


class VerifyReleaseTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.zip = self.root / "mac.zip"
        self.zip_info()
        runner = patch("subprocess.run")
        self.aapt = runner.start()
        self.addCleanup(runner.stop)
        self.aapt.return_value.stdout = BADGING

    def zip_info(self, count=1, fmt=plistlib.FMT_XML, **fields):
        info = dict(CFBundleIdentifier="io.github.folo-free.reader",
                    CFBundleShortVersionString="1.1.3", CFBundleVersion="9")
        with zipfile.ZipFile(self.zip, "w") as bundle, warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            for _ in range(count):
                bundle.writestr(gate["PLIST"], plistlib.dumps({**info, **fields}, fmt=fmt))

    def write_plist_entry(self, data, *, mode=0, compression=zipfile.ZIP_STORED, spoof_size=None):
        entry = zipfile.ZipInfo(gate["PLIST"])
        entry.compress_type = compression
        if mode:
            entry.external_attr = mode << 16
        with zipfile.ZipFile(self.zip, "w") as bundle:
            bundle.writestr(entry, data)
        if spoof_size is not None:
            raw = bytearray(self.zip.read_bytes())
            cd = raw.rindex(b"PK\x01\x02")
            raw[cd + 24:cd + 28] = struct.pack("<I", spoof_size)
            self.zip.write_bytes(raw)

    def verify(self, tag="v1.1.3"):
        gate["verify"](tag, self.zip, self.root / "android.apk")

    def test_independent_build_numbers_and_both_plist_formats(self):
        with patch.dict(os.environ, ANDROID_HOME=str(self.root)):
            for fmt in [plistlib.FMT_XML, plistlib.FMT_BINARY]:
                self.zip_info(fmt=fmt)
                self.verify()
                self.assertEqual(self.aapt.call_args[0][0][0], self.root / "build-tools/36.0.0/aapt")

    def test_rejects_invalid_tag(self):
        for tag in ["1.1.3", "v01.1.3", "v1.1.3-rc", "v1.1.3\n"]:
            with self.subTest(tag=tag), self.assertRaises(ValueError):
                self.verify(tag)

    def test_stale_or_invalid_plist(self):
        for change in [dict(CFBundleShortVersionString="1.1.1"), dict(CFBundleIdentifier="other"),
                       dict(CFBundleVersion="0"), dict(count=0), dict(count=2)]:
            self.zip_info(**change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.verify()
        self.aapt.assert_not_called()

    def test_plist_boundaries(self):
        valid = dict(CFBundleIdentifier="io.github.folo-free.reader",
                     CFBundleShortVersionString="1.1.3", CFBundleVersion="9")
        oversized = plistlib.dumps({**valid, "pad": "x" * (gate["MAX_PLIST_BYTES"] + 4096)})
        cases = [
            ("symlink", lambda: self.write_plist_entry(
                plistlib.dumps(valid), mode=stat.S_IFLNK | 0o777)),
            ("declared_oversize", lambda: self.write_plist_entry(
                oversized, compression=zipfile.ZIP_DEFLATED)),
            ("spoofed_oversize", lambda: self.write_plist_entry(
                oversized, compression=zipfile.ZIP_DEFLATED, spoof_size=64)),
            ("xml_non_dict", lambda: self.write_plist_entry(
                plistlib.dumps(["not-a-dict"], fmt=plistlib.FMT_XML))),
            ("binary_non_dict", lambda: self.write_plist_entry(
                plistlib.dumps(["not-a-dict"], fmt=plistlib.FMT_BINARY))),
        ]
        for name, prepare in cases:
            prepare()
            with self.subTest(case=name), self.assertRaises((ValueError, zipfile.BadZipFile)):
                self.verify()
        self.aapt.assert_not_called()

    def test_incompatible_or_malformed_package(self):
        for text in [BADGING.replace("1.1.3", "1.1.2"), BADGING.replace("folofree", "other"),
                     BADGING.replace("7", "0"), BADGING + " versionCode='8'",
                     BADGING + "\n" + BADGING, "no package"]:
            self.aapt.return_value.stdout = text
            with self.subTest(text=text), self.assertRaises(ValueError):
                self.verify()

    def test_aapt_failure(self):
        self.aapt.side_effect = subprocess.CalledProcessError(1, "aapt")
        with self.assertRaises(subprocess.CalledProcessError) as ctx:
            self.verify()
        self.assertIn("1", str(ctx.exception))

    def test_aapt_failure_sanitizes_diagnostics(self):
        secret_apk = self.root / "private-dir" / "android.apk"
        stderr = (
            "W/zipro (12): Error opening archive /Users/alice/Folo Free/app.apk\n"
            f"ERROR: dump failed for '{secret_apk}' (ref '/Users/alice/Folo Free/ref.apk') "
            "KEYSTORE_PASSWORD=topsecret token=dummy-unexpected-diagnostic\n"
            "extra raw dump line that should not appear\n"
        )
        self.aapt.side_effect = subprocess.CalledProcessError(
            2, [self.root / "build-tools/36.0.0/aapt", "dump", "badging", secret_apk], stderr=stderr)
        with patch.dict(os.environ, ANDROID_HOME=str(self.root)):
            with self.assertRaises(subprocess.CalledProcessError) as ctx:
                gate["verify"]("v1.1.3", self.zip, secret_apk)
        message = str(ctx.exception)
        self.assertNotIn("\n", message)
        self.assertIn("2", message)
        self.assertIn("dump failed", message)
        for leaked in [str(self.root), "private-dir", "/Users/alice", "topsecret", "dummy-unexpected-diagnostic", "extra raw dump"]:
            self.assertNotIn(leaked, message)

    def test_aapt_timeout_and_os_error_hide_paths(self):
        self.aapt.side_effect = subprocess.TimeoutExpired([str(self.root / "aapt")], 30)
        with self.assertRaises(subprocess.TimeoutExpired) as ctx:
            self.verify()
        self.assertNotIn(str(self.root), str(ctx.exception))
        self.aapt.side_effect = FileNotFoundError(2, "No such file or directory", str(self.root / "aapt"))
        with self.assertRaises(OSError) as ctx:
            self.verify()
        self.assertNotIn(str(self.root), str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
