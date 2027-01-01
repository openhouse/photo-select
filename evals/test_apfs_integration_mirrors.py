import copy
from types import SimpleNamespace
import unittest

from apfs_integration_mirrors import check_original, mirror_members


class IntegrationMirrors(unittest.TestCase):
    def setUp(self):
        self.row = dict(filename="same.jpg", bytes=8, sha256="a" * 64,
                        originalIno=18, originalDev=300, originalMtimeMs=22.25)
        self.source = dict(id="A", level=2, terminalLevel=3, unfilteredCount=2,
                           directory="/photos/game/_sources/A/_level-002",
                           originalDirectory="/photos/run/_keep/_level-002")
        self.mirror = dict(self.source, rawFilenames=["other.jpg", "same.jpg"], files=[self.row])
        self.consumer = dict(self.source, files=[{k: self.row[k] for k in ("filename", "bytes", "sha256")}])
        self.level = dict(self.source, directory=self.source["originalDirectory"], filenames=["same.jpg"])

    def test_named_files_resolve_across_all_three_records(self):
        self.assertEqual(mirror_members(self.mirror, self.level, self.consumer), {"same.jpg": self.row})

    def test_reject_digest_changes_duplicate_and_unlisted_names(self):
        for kind in ("different bytes", "duplicate", "unlisted", "traversal", "different original"):
            with self.subTest(kind=kind):
                s, level, c = copy.deepcopy((self.mirror, self.level, self.consumer))
                if kind == "different bytes":
                    c["files"][0]["sha256"] = "b" * 64
                elif kind == "duplicate":
                    s["files"] += s["files"]
                elif kind == "unlisted":
                    s["rawFilenames"][1] = "another.jpg"
                elif kind == "traversal":
                    s["rawFilenames"][0] = "../other.jpg"
                else:
                    level["directory"] = s["directory"]
                with self.assertRaises(ValueError):
                    mirror_members(s, level, c)

    def test_mount_device_number_can_change_but_original_inode_and_time_are_pinned(self):
        original = SimpleNamespace(st_dev=20, st_ino=18, st_size=8, st_mtime_ns=22_250_000)
        duplicate = SimpleNamespace(**{**vars(original), "st_ino": 19})
        check_original(self.row, original, duplicate)
        for key, value in (("st_dev", 99), ("st_ino", 18), ("st_size", 9), ("st_mtime_ns", 24_000_000)):
            with self.subTest(field=key), self.assertRaises(ValueError):
                check_original(self.row, original, SimpleNamespace(**{**vars(duplicate), key: value}))
        with self.assertRaises(ValueError):
            check_original(self.row, SimpleNamespace(**{**vars(original), "st_ino": 17}), duplicate)


if __name__ == "__main__":
    unittest.main()
