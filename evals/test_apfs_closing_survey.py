import unittest

from apfs_closing_survey import decision, differences, private_curation_route, shares_with_keeper, verify_report


class ClosingSurvey(unittest.TestCase):
    def setUp(self):
        self.g = (9, 17, 22, 40, 81)
        self.h = (9, 18, 22, 40, 82)
        self.k = (9, 31, 22, 42, 83)
        self.roster = [(("deep/_keep", "renamed"), self.g)]
        self.proof = dict(censusComplete=True, catalogCurrent=True, eventHistoryComplete=True,
                          throughEvent=81, gaps=0, expectedPaths=1, rosterSHA256="a" * 64,
                          outcomesSHA256="a" * 64)
        self.counts = dict(sharing=1)

    def test_enroll_new_version_even_if_counts_match(self):
        old = [(("deep", "old.jpg"), self.g), (("deep/_keep", "renamed"), self.h)]
        self.assertEqual(list(differences(self.roster, old)), [
            ("removed", ("deep", "old.jpg"), None, self.g),
            ("changed", ("deep/_keep", "renamed"), self.g, self.h)])
        self.assertEqual(list(differences(self.roster, [])), [
            ("new", ("deep/_keep", "renamed"), self.g, None)])
        self.assertEqual(list(differences(self.roster, self.roster)), [])

    def test_duplicate_or_unsorted_inputs_fail(self):
        for rows in [self.roster * 2, self.roster + [(("a", "x"), self.g)]]:
            with self.assertRaises(ValueError):
                list(differences(rows, []))

    def test_native_proof(self):
        self.assertTrue(shares_with_keeper(self.g, self.k, 7, 7, 0, 1))
        for args in [(self.g,self.g,7,7,0,1), (self.g,self.k,0,0,0,1),
                     (self.g,self.k,7,8,0,1), (self.g,self.k,7,7,5,1),
                     (self.g,self.k,7,7,0,2), (self.g,(2,*self.k[1:]),7,7,0,1)]:
            self.assertFalse(shares_with_keeper(*args))

    def test_discovered_then_verified(self):
        self.assertEqual(decision(self.proof, {"pending": 1}), "work remains")
        self.assertEqual(decision(self.proof, self.counts), "verified through cutoff")

    def test_coverage_gaps_and_unresolved_paths_remain_visible(self):
        self.assertEqual(decision(self.proof, {"held": 1}), "accounted with exceptions")
        self.assertEqual(decision(dict(self.proof, gaps=1), self.counts), "accounted with exceptions")
        self.assertEqual(decision(self.proof, {"protected": 1}), "verified through cutoff")
        self.assertEqual(decision(self.proof, {"different": 1}), "verified through cutoff")

    def test_known_managed_workflow_returns_to_preflight(self):
        documented = {"run-example"}
        root = ".photo-select/runs/run-example/images"
        for folder in (root, root + "/_keep", root + "/_level-001"):
            self.assertEqual(private_curation_route(folder, documented), "documented private workflow")
        for folder in (root + "/_aside", root + "/_keep/_keep", ".photo-select/runs/run-new/images"):
            self.assertEqual(private_curation_route(folder, documented), "needs workflow evidence")
        self.assertIsNone(private_curation_route("backup/unrelated", documented))

    def test_report_cannot_promote_pending_paths_to_verified(self):
        report = dict(proof=self.proof, counts={"pending": 1}, decision="work remains")
        self.assertEqual(verify_report(report), "work remains")
        with self.assertRaises(ValueError):
            verify_report(dict(report, decision="verified through cutoff"))

    def test_fresh_catalog_clean_history_and_identical_rosters_required(self):
        for field in ("censusComplete", "catalogCurrent", "eventHistoryComplete"):
            self.assertEqual(decision(dict(self.proof, **{field:False}), self.counts), "repeat survey")
        self.assertEqual(decision(dict(self.proof, throughEvent=None), self.counts), "repeat survey")
        self.assertEqual(decision(dict(self.proof, outcomesSHA256="b"*64), self.counts), "repeat survey")
        self.assertEqual(decision(self.proof, {}), "repeat survey")
        with self.assertRaises(ValueError):
            decision(self.proof, {"unknown":1})
