"""Portable, synthetic evidence for the RFC 0015 historical archive policy."""
import copy
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from apfs_historical_repair import assess, DECISION, PROVENANCE, preserved_keeper_fork


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


class HistoricalRepair(unittest.TestCase):
    def test_extra_keeper_fork_is_verified_without_adding_it_to_a_forkless_target(self):
        key = "com.apple.ResourceFork"
        source = dict(device=7, inode=11, cloneID=123, changeTimeNs=55,
                      resourceForkBytes=32, xattrs={key:digest("original fork")})
        old = dict(device=7, inode=12, resourceForkBytes=0, xattrs={})
        new = dict(old, inode=13, cloneID=123, private=0)
        preserved_keeper_fork(source, source, old, new)
        for current, earlier, fresh in [
            (dict(source, xattrs={key:digest("edited")}), old, new),
            (dict(source, resourceForkBytes=31), old, new),
            (dict(source, inode=20), old, new),
            (source, dict(old,xattrs={key:digest("historical")}), new),
            (source, old, dict(new,resourceForkBytes=1)),
            (source, old, dict(new,inode=old["inode"])),
            (source, old, dict(new,private=4096)),
        ]:
            with self.assertRaises(ValueError):
                preserved_keeper_fork(source, current, earlier, fresh)

    def setUp(self):
        source = dict(device=7, inode=10, links=1, cloneID=10, private=4096, allocated=4096,
                      resourceForkBytes=0, dataBytes=4000, birth=100, modified=120, added=101,
                      accessed=130, backup=0, changeTimeNs=140, mode=0o600, uid=501, gid=20,
                      flags=0, acl=digest("acl"), sha256=digest("jpeg"),
                      xattrs={PROVENANCE: digest("historical"), "com.apple.metadata:_kMDItemUserTags": digest("blue")})
        old = dict(source, inode=20, cloneID=20, birth=200, modified=220, added=201)
        context = {key: digest(key) for key in ("sourceMembers", "targetMembers", "sourceControls", "targetControls")}
        self.base = dict(volume="fixture-volume", directory="archive", device=7, context=context,
                         files={"sample.jpg": {"source": source, "target": old}})
        self.raw = json.dumps(self.base)
        self.fingerprint = digest(self.raw)
        self.decision = dict(decision=DECISION, volumeUUID="fixture-volume", folder="archive",
                             baselineSha256=self.fingerprint, targetCount=1)
        observed = dict(source=dict(source, private=0), displaced=dict(old),
                        replacement=dict(old, inode=30, cloneID=10, private=0, changeTimeNs=999, xattrs=old["xattrs"].copy()))
        self.pre = dict(phase="before-release", baselineSha256=self.fingerprint, volume="fixture-volume",
                        directory="archive", context=context.copy(), stagedOriginalCount=1,
                        files=[{"name": "sample.jpg", "observations": copy.deepcopy(observed)}])
        self.post = copy.deepcopy(self.pre)
        self.post.update(phase="after-release", stagedOriginalCount=0)
        self.post["files"][0]["observations"]["displaced"] = None

    def evaluate(self, pre=None, post=None, decision=None):
        return assess(self.base, self.fingerprint, self.pre if pre is None else pre, post, decision)

    def test_space_is_counted_only_after_release(self):
        self.assertEqual(self.evaluate()["releasedPrivateBytes"], 0)
        self.assertEqual(self.evaluate(post=self.post)["releasedPrivateBytes"], 4096)

    def test_private_provenance_history_survives_both_phases(self):
        decision = dict(self.decision, archiveOriginalProvenance=True, historyDecisionSha256=digest("choice"))
        for receipt in (self.pre, self.post):
            row = receipt["files"][0]
            row["observations"]["replacement"]["xattrs"][PROVENANCE] = digest("assigned")
            row["originHistory"] = dict(oldHex=b"historical".hex(), newHex=b"assigned".hex(),
                                        oldID=20, newID=30, oldCtime=140, decisionSha256=digest("choice"))
        self.assertEqual(self.evaluate(post=self.post, decision=decision)["provenanceChanges"], 1)
        for key, value in (("oldHex", "00"), ("newHex", ""), ("oldID", 30), ("newID", 20),
                           ("oldCtime", 141), ("decisionSha256", digest("other"))):
            post = copy.deepcopy(self.post)
            post["files"][0]["originHistory"][key] = value
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "private provenance"):
                self.evaluate(post=post, decision=decision)

    def test_authorization_is_one_attribute_and_one_cohort(self):
        for receipt in (self.pre, self.post):
            receipt["files"][0]["observations"]["replacement"]["xattrs"][PROVENANCE] = digest("assigned")
        with self.assertRaises(ValueError):
            self.evaluate()
        self.assertEqual(self.evaluate(post=self.post, decision=self.decision)["provenanceChanges"], 1)
        for key, value in (("folder", "elsewhere"), ("volumeUUID", "another"), ("baselineSha256", digest("another")),
                           ("targetCount", True), ("targetCount", 2), ("decision", "allow all")):
            with self.subTest(key=key, value=value), self.assertRaises(ValueError):
                self.evaluate(decision=dict(self.decision, **{key: value}))

    def test_different_tags_missing_provenance_and_unknown_observations_hold(self):
        for update in ({}, {PROVENANCE: digest("new")}, {"another": digest("new")},
                       {PROVENANCE: digest("new"), "com.apple.metadata:_kMDItemUserTags": digest("red")}, None):
            pre = copy.deepcopy(self.pre)
            pre["files"][0]["observations"]["replacement"]["xattrs"] = update
            with self.subTest(update=update), self.assertRaises(ValueError):
                self.evaluate(pre, decision=self.decision)
        pre = copy.deepcopy(self.pre)
        del pre["files"][0]["observations"]["replacement"]["xattrs"][PROVENANCE]
        with self.assertRaises(ValueError):
            self.evaluate(pre, decision=self.decision)

    def test_changed_or_unshared_file_holds(self):
        for role, key, value in (
            ("source", "inode", 91), ("source", "sha256", digest("edit")), ("displaced", "private", 1),
            ("displaced", "acl", digest("new ACL")), ("replacement", "device", 8), ("replacement", "inode", 10),
            ("replacement", "links", 2), ("replacement", "private", 4096), ("replacement", "cloneID", 44),
            ("replacement", "allocated", 0), ("replacement", "sha256", digest("other bytes")),
            ("replacement", "birth", 201), ("replacement", "modified", 217), ("replacement", "added", 0),
            ("replacement", "accessed", 131), ("replacement", "backup", None), ("replacement", "flags", 1),
            ("replacement", "uid", 502), ("replacement", "mode", 0o644), ("replacement", "resourceForkBytes", 1)):
            pre = copy.deepcopy(self.pre)
            pre["files"][0]["observations"][role][key] = value
            with self.subTest(role=role, key=key), self.assertRaises(ValueError):
                self.evaluate(pre, decision=self.decision)

    def test_interrupted_release_and_identity_substitution_hold(self):
        for mutation in ("missing", "duplicate", "original-present", "different-replacement", "control", "wrong-phase"):
            post = copy.deepcopy(self.post)
            if mutation == "missing":
                post["files"].clear()
            elif mutation == "duplicate":
                post["files"] *= 2
            elif mutation == "original-present":
                post["stagedOriginalCount"] = 1
            elif mutation == "different-replacement":
                post["files"][0]["observations"]["replacement"]["inode"] = 40
            elif mutation == "control":
                post["context"]["targetControls"] = digest("edited")
            else:
                post["phase"] = "before-release"
            with self.subTest(mutation=mutation), self.assertRaises(ValueError):
                self.evaluate(post=post)

    def test_keeper_cannot_be_billed_and_replacements_cannot_alias(self):
        second = copy.deepcopy(self.base["files"]["sample.jpg"])
        self.base["files"]["two.jpg"] = second
        second["target"]["inode"] = 10
        with self.assertRaises(ValueError):
            self.evaluate()
        second["target"].update(inode=21, cloneID=21)
        row = copy.deepcopy(self.pre["files"][0])
        row["name"] = "two.jpg"
        row["observations"]["displaced"] = second["target"].copy()
        self.pre["files"].append(row)
        self.pre["stagedOriginalCount"] = 2
        with self.assertRaisesRegex(ValueError, "reuses a file identity"):
            self.evaluate()

    def test_same_allocation_cannot_be_claimed_twice(self):
        second = copy.deepcopy(self.base["files"]["sample.jpg"])
        second["target"]["inode"] += 1
        self.base["files"]["another.jpg"] = second
        with self.assertRaisesRegex(ValueError, "duplicate original allocation"):
            self.evaluate()

    def test_native_receipt_is_bound_to_the_measured_sources(self):
        folder = Path(__file__).parent
        report = json.loads((folder / "reports/apfs-historical-repair.json").read_text())
        sources = {"apfs_historical_probe.py", "apfs_historical_repair.py", "apfs_materialization.py"}
        self.assertEqual(set(report["sourceSha256"]), sources)
        for name in sources:
            self.assertEqual(hashlib.sha256((folder / name).read_bytes()).hexdigest(), report["sourceSha256"][name])
        self.assertTrue(report["finderTagsMatched"])
        self.assertEqual(report["extraKeeperFork"],dict(keeperForkBytes=16*1024,destinationForkBytes=0,replacementPrivateBytes=0))
        self.assertEqual((report["datesMatched"], report["replacementPrivateBytes"]), (5, 0))
        self.assertLess(0, report["privateBytesAfterEdit"])
        self.assertLess(report["privateBytesAfterEdit"], report["originalPrivateBytes"])

    def test_cli_binds_exact_baseline_bytes_and_rejects_duplicate_keys(self):
        with tempfile.TemporaryDirectory() as scratch:
            base, pre = (Path(scratch) / n for n in ("base.json", "pre.json"))
            base.write_text(self.raw)
            pre.write_text(json.dumps(self.pre))
            cmd = [sys.executable, str(Path(__file__).with_name("apfs_historical_repair.py")), str(base), str(pre)]
            def run():
                return subprocess.run(cmd, capture_output=True, text=True)
            self.assertEqual(json.loads(run().stdout)["files"], 1)
            base.write_text(self.raw + "\n")
            self.assertNotEqual(run().returncode, 0)
            base.write_text('{"files": {}, "files": {}}')
            self.assertIn("duplicate JSON key", run().stderr)


if __name__ == "__main__":
    unittest.main()
