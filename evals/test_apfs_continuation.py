"""Synthetic rollout cases. All paths are evidence labels and are never opened."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import apfs_continuation as rollout
import test_apfs_historical_repair as pilot_fixtures


class ReleaseRates(unittest.TestCase):
    def row(self, number, seconds, amount, **changes):
        end = (number+10)*1000*10**9
        row = dict(workflow="archive", files=96, privateBytes=amount, startedNs=end-seconds*10**9,
                   finishedNs=end, independentlyVerified=True, method="current",
                   independentSHA256=hashlib.sha256(str(number).encode()).hexdigest())
        return {**row, **changes}

    def test_current_method_and_latest_completed_batches_determine_the_weighted_rate(self):
        rows = [self.row(1, 240, 100_000_000), self.row(2, 30, 100_000_000), self.row(3, 60, 200_000_000),
                self.row(4, 400, 1, method="earlier"), self.row(5, 1, 900_000_000, independentlyVerified=False),
                self.row(6, 1, 400_000_000, files=2), self.row(7, 1, 400_000_000, workflow="single pilot")]
        rates = rollout.recent_release_rates(list(reversed(rows)), "current", window=2)
        self.assertEqual(len(rates), 1)
        result = rates[0]
        self.assertEqual((result["files"], result["privateBytes"], result["batchSeconds"]), (192, 300_000_000, 90))
        self.assertEqual(result["independentReceipts"], [r["independentSHA256"] for r in rows[1:3]])
        self.assertEqual(result["decimalMBPerMinute"], 200)
        rows[2]["privateBytes"] = 100_000_000
        self.assertEqual(rollout.recent_release_rates(rows, "current", window=2)[0]["decimalMBPerMinute"], 133.3)

    def test_a_duplicate_receipt_or_invalid_measurement_cannot_raise_priority(self):
        row = self.row(1, 5, 100)
        for bad in ([row,row], [dict(row, finishedNs=row["startedNs"])], [dict(row, privateBytes=-1)],
                    [dict(row, files=True)], [dict(row, independentSHA256="missing")]):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                rollout.recent_release_rates(bad, "current")


class Continuation(unittest.TestCase):
    def setUp(self):
        fixture = pilot_fixtures.HistoricalRepair()
        fixture.setUp()
        self.fixture = fixture
        native = fixture.base["files"]["sample.jpg"]
        self.keeper, self.old = (rollout.from_receipt(native[k]) for k in ("source", "target"))
        self.row = dict(cohort="first", target="archive/sample.jpg", source="keepers/sample.jpg",
                        sha256=native["target"]["sha256"], state="metadata match",
                        privateBytes=4096, proof="direct full-file SHA-256 comparison",
                        targetObservation=self.old, sourceObservation=self.keeper)
        self.live = dict(volume="fixture-volume", device=7, reserved=[], targetDirectories=["archive", "next"], files={
            self.row["target"]: self.old.copy(), self.row["source"]: self.keeper.copy()})

    def review(self, rows=None, completed=None):
        return rollout.reconcile(rows or [self.row], self.live, "fixture-volume", completed or {})

    def test_projection_counts_wholly_private_targets(self):
        result = self.review()
        self.assertEqual(result["preflightCandidates"], {"files": 1, "privateBytes": 4096})
        self.assertEqual(result["verifiedCompleted"]["files"], 0)
        self.assertEqual(result["groups"]["first"]["preflightCandidates"], result["preflightCandidates"])

    def test_closed_on_changed_or_missing_evidence(self):
        for change in ({"inode": 21}, {"changeTimeNs": 899}, {"cloneID": 11}, {"privateBytes": 0},
                       {"privateBytes": 2048}, {"links": 2}, {"resourceForkBytes": 7},
                       {"xattrFingerprint": "missing"}, {"device": 9}, {"allocatedDataBytes": True}):
            with self.subTest(change=change):
                self.live["files"][self.row["target"]] = dict(self.old, **change)
                self.assertEqual(self.review()["preflightCandidates"]["files"], 0)
        del self.live["files"][self.row["target"]]
        self.assertEqual(self.review()["preflightCandidates"]["files"], 0)

    def test_keepers_backups_and_ambiguous_allocations_are_reserved_globally(self):
        other = dict(self.row, cohort="elsewhere", target="next/other.jpg")
        self.live["files"][other["target"]] = self.old.copy()
        self.assertEqual(self.review([self.row, other])["preflightCandidates"]["privateBytes"], 0)
        other.update(targetObservation=dict(self.old, inode=44, cloneID=44), sourceObservation=self.old,
                     source=self.row["target"])
        self.live["files"][other["target"]] = other["targetObservation"]
        self.assertEqual(self.review([self.row, other])["preflightCandidates"]["files"], 1)
        self.live["reserved"] = [{"inode": 55, "cloneID": self.old["cloneID"]}]
        self.assertEqual(self.review()["preflightCandidates"]["files"], 0)

    def test_held_editions_and_metadata_are_excluded(self):
        for state in ("metadata differs", "held", "screened", "retained keeper"):
            self.assertEqual(self.review([dict(self.row, state=state)])["preflightCandidates"]["files"], 0)
        self.row["sha256"] = None
        self.assertEqual(self.review()["preflightCandidates"]["files"], 0)

    def test_only_named_downstream_jpegs_can_advance(self):
        self.live["targetDirectories"].extend(["archive/.cache", "Pictures/Photos.photoslibrary/originals"])
        for dst in ("library/sample.jpg", "archive/sidecar.json", "archive/.cache/p.jpg",
                    "Pictures/Photos.photoslibrary/originals/x.jpg"):
            with self.subTest(dst=dst):
                self.live["files"][dst] = self.old.copy()
                self.assertEqual(self.review([dict(self.row, target=dst)])["preflightCandidates"]["files"], 0)

    def test_many_distinct_targets_can_keep_the_same_already_shared_source(self):
        other = dict(self.row, cohort="second", target="next/sibling.jpg",
                     targetObservation=dict(self.old, inode=33, cloneID=33))
        self.live["files"][other["target"]] = other["targetObservation"]
        self.live["files"][self.row["source"]]["privateBytes"] = 0
        self.assertEqual(self.review([self.row, other])["preflightCandidates"], {"files": 2, "privateBytes": 8192})

    def test_a_hash_label_requires_complete_comparison_evidence(self):
        for proof in (None, "name and length", "sampled"):
            with self.subTest(proof=proof):
                self.assertEqual(self.review([dict(self.row, proof=proof)])["preflightCandidates"]["files"], 0)

    def test_rebound_keeper_is_reserved_even_when_its_pair_is_held(self):
        other = dict(self.row, target="next/other.jpg", source="next/keeper.jpg",
                     targetObservation=dict(self.old, inode=80, cloneID=80),
                     sourceObservation=dict(self.keeper, inode=90, cloneID=90))
        self.live["files"][other["target"]] = other["targetObservation"]
        self.live["files"][other["source"]] = self.old.copy()
        self.assertEqual(self.review([self.row, other])["preflightCandidates"]["files"], 0)

    def test_verified_completion_cannot_reenter_the_estimate(self):
        f = self.fixture
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            for name, value in (("baseline", f.base), ("verified-before-release", f.pre),
                                ("verified-after-release", f.post)):
                (root / (name + ".json")).write_text(json.dumps(value))
            completed = rollout.load_completed([root], self.live["volume"], 7)
            self.assertEqual(self.review(completed=completed)["preflightCandidates"]["files"], 0)
            self.assertEqual(self.review(completed=completed)["verifiedCompleted"]["files"], 0)
            for role, p in (("source", self.row["source"]), ("replacement", self.row["target"])):
                self.live["files"][p] = rollout.from_receipt(f.post["files"][0]["observations"][role])
            self.assertEqual(self.review(completed=completed)["verifiedCompleted"], {"files": 1, "privateBytes": 4096})
            with self.assertRaises(ValueError):
                rollout.load_completed([root, root], self.live["volume"], 7)
            (root / "verified-after-release.json").unlink()
            with self.assertRaises(OSError):
                rollout.load_completed([root], self.live["volume"], 7)

    def test_native_interruption_report_matches_the_measured_sources(self):
        folder = Path(__file__).parent
        report = json.loads((folder / "reports/apfs-continuation.json").read_text())
        sources = {"apfs_continuation_probe.py", "apfs_historical_probe.py",
                   "apfs_historical_repair.py", "apfs_materialization.py"}
        self.assertEqual(set(report["sourceSha256"]), sources)
        for filename in sources:
            self.assertEqual(hashlib.sha256((folder / filename).read_bytes()).hexdigest(),
                             report["sourceSha256"][filename])
        for flag in ("partialExchangeObserved", "partialReleaseObserved", "unexpectedOriginalRetained",
                     "repeatReleaseVerified"):
            self.assertIs(report[flag], True)
        self.assertEqual((report["files"], report["originalPrivateBytes"], report["replacementPrivateBytes"]),
                         (2, 2097152, 0))

    def test_legacy_export_report_preserves_unverified_files_and_siblings(self):
        folder = Path(__file__).parent
        report = json.loads((folder / "reports/apfs-filter-continuation.json").read_bytes())
        self.assertEqual(report["probeSha256"], hashlib.sha256((folder / "apfs_filter_continuation_probe.py").read_bytes()).hexdigest())
        self.assertEqual(report["legacyStatus"], "needs-prep")
        for name in ("untrackedCloneHeldOnExport", "untrackedCloneHeldOnRefresh",
                     "staleDestinationReceiptHeld", "unaffectedSiblingReused"):
            self.assertIs(report[name], True)
        self.assertEqual(report["privateBytesOnVerifiedReplacements"], 0)
        self.assertRegex(report["filterRevision"], r"^[0-9a-f]{40}$")
        self.assertTrue(all(rollout.is_digest(report["codeSha256"][app]) for app in ("photo-select", "photo-filter")))

    def test_cli_binds_inventory_and_mount_and_never_opens_evidence_paths(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            inventory, live = root / "list.jsonl", root / "live.json"
            inventory.write_text(json.dumps(self.row) + "\n")
            self.live["inventorySha256"] = hashlib.sha256(inventory.read_bytes()).hexdigest()
            live.write_text(json.dumps(self.live))
            cmd = [sys.executable, str(Path(rollout.__file__)), str(inventory), str(live), "--volume"]
            def run(volume):
                return subprocess.run(cmd + [volume], cwd=root, capture_output=True, text=True)
            self.assertEqual(run("fixture-volume").returncode, 0)
            self.assertNotEqual(run("different-volume").returncode, 0)
            inventory.write_text(inventory.read_text() + "\n")
            self.assertNotEqual(run("fixture-volume").returncode, 0)
