"""Focused storage tests: python3 -m unittest discover -s skills/librepaper/scripts."""
import importlib.machinery
import os
from pathlib import Path
import tempfile
import unittest

lp = importlib.machinery.SourceFileLoader("lp", str(Path(__file__).with_name("lp"))).load_module()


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
