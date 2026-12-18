"""Focused storage tests: python3 -m unittest discover -s skills/librepaper/scripts."""
import runpy
import types
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

lp = types.SimpleNamespace(**runpy.run_path(str(Path(__file__).with_name("lp"))))


@unittest.skipUnless(hasattr(os, "getuid"), "POSIX private store permissions")
class PrivateStorage(unittest.TestCase):
    def test_private_cache_is_preserved(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "token"
            lp.write_private(str(path), "old")
            lp.write_private(str(path), "new")
            self.assertEqual(lp.read_private(str(path)), "new")
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)

    def test_public_directory_is_rejected_without_modification(self):
        with tempfile.TemporaryDirectory() as root:
            os.chmod(root, 0o755)
            path = Path(root) / "token"
            path.write_text("original")
            for operation in (lambda: lp.write_private(str(path), "secret"),
                              lambda: lp.read_private(str(path)),
                              lambda: lp.remove_private(str(path))):
                with self.assertRaises(OSError):
                    operation()
            self.assertEqual(path.read_text(), "original")

    def test_symlink_file_is_never_followed(self):
        with tempfile.TemporaryDirectory() as root:
            target = Path(root) / "target"
            target.write_text("original")
            link = Path(root) / "token"
            link.symlink_to(target)
            for operation in (lambda: lp.write_private(str(link), "secret"),
                              lambda: lp.read_private(str(link)),
                              lambda: lp.remove_private(str(link))):
                with self.assertRaises(OSError):
                    operation()
            self.assertEqual(target.read_text(), "original")
            self.assertTrue(link.is_symlink())

    def test_explicit_file_in_public_directory(self):
        with tempfile.TemporaryDirectory() as root:
            os.chmod(root, 0o755)
            path = Path(root) / "chosen-token"
            lp.write_private(str(path), "secret", managed=False)
            self.assertEqual(path.read_text(), "secret")
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)

    def test_fallback_store_accepts_only_private_directory(self):
        with tempfile.TemporaryDirectory() as root:
            primary = Path(root) / "primary"
            fallback = Path(root) / "fallback"
            primary.mkdir(mode=0o755)
            fallback.mkdir(mode=0o700)
            token = "lpt_aHR0cHM6Ly9leGFtcGxlLmNvbQ.project.secret"
            namespace = lp.store_private.__globals__
            with patch.dict(namespace, primary_dir=lambda: str(primary),
                            fallback_dir=lambda: str(fallback)):
                path = lp.store_private("sample.token", token)
                self.assertEqual(Path(path).parent, fallback)
                self.assertEqual(lp.stored_tokens()[0]["value"], token)
                os.chmod(fallback, 0o755)
                self.assertEqual(lp.stored_tokens(), [])
                with self.assertRaises(SystemExit):
                    lp.store_private("sample.token", "replacement")
                self.assertEqual(Path(path).read_text(), token)
