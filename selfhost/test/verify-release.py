"""Exercise the release gate without real APKs or signing material."""
import os
import plistlib
import runpy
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

    def test_incompatible_or_malformed_package(self):
        for text in [BADGING.replace("1.1.3", "1.1.2"), BADGING.replace("folofree", "other"),
                     BADGING.replace("7", "0"), BADGING + " versionCode='8'",
                     BADGING + "\n" + BADGING, "no package"]:
            self.aapt.return_value.stdout = text
            with self.subTest(text=text), self.assertRaises(ValueError):
                self.verify()

    def test_aapt_failure(self):
        self.aapt.side_effect = subprocess.CalledProcessError(1, "aapt")
        with self.assertRaises(subprocess.CalledProcessError):
            self.verify()


if __name__ == "__main__":
    unittest.main()
