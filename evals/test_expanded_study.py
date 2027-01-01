import csv
import json
import tempfile
import unittest
from decimal import Decimal
from pathlib import Path

import expanded_study as study


class ExpandedStudy(unittest.TestCase):
    def test_nested_samples_and_pilot(self):
        initial, rows, extension, full, new, warm, stable = study.replay()
        self.assertEqual((len(initial), len(rows)), (44, 10))
        for sample, size, keeps in [(rows, 500, 304), (extension, 340, 199), (full, 510, 311)]:
            self.assertEqual({(v["n"], v["ref"]) for v in sample.values()}, {(size, keeps)})
        for k, r in rows.items():
            self.assertEqual(r["tp"], int(initial[k]["hits"]) + extension[k]["tp"])
            self.assertEqual(r["usd40"], r["usd"] * 40 / r["n"])
        self.assertEqual([rows[k]["tp"] for k in study.ARMS], [304, 263, 243, 252, 274, 249, 257, 276, 272, 281])
        winners = ["N", "J-max", "S-medium", "O-medium", "O-xhigh", "O-low", "M-medium"]
        self.assertEqual(study.frontier(rows), winners)
        self.assertEqual([stable[k] for k in winners], [49, 50, 50, 49, 49, 49, 50])
        self.assertEqual({k: (z["n"], z["tp"]) for k, z in warm.items()},
                         {"O-low": (490, 269), "O-medium": (490, 266), "O-xhigh": (490, 267)})
        self.assertLess(warm["O-low"]["usd"], warm["O-medium"]["usd"])

    def test_all_charges_and_unobserved_answer(self):
        _, main, _, full, new, _, _ = study.replay()
        self.assertEqual(sum(r["n"] for r in new.values()), 1750)
        self.assertEqual(sum(r["n"]-r["missing"] for r in new.values()), 1749)
        self.assertEqual(new["M-medium"]["dialogueHolds"], 12)
        self.assertEqual(sum(r["usd"] for r in new.values()), Decimal("67.02487835"))
        self.assertEqual(full["S-low"]["usd"]-main["S-low"]["usd"], Decimal("0.08588695"))
        self.assertEqual((full["S-low"]["tp"], full["S-low"]["unknown"]), (254, 1))
        for upper in [True, False]:
            self.assertEqual(study.frontier(full, upper), study.frontier(main))

    def test_frontier_compares_full_precision_and_excludes_self(self):
        def point(usd, hits):
            return dict(usd=Decimal(usd), tp=hits, n=500, ref=304)
        rows = {study.REF: point("0", 304), "a": point("1.0001", 2), "b": point("1.0002", 3),
                "c": point("1.0002", 2), "d": point("1.0001", 2)}
        self.assertEqual(study.frontier(rows), ["a", "d", "b"])
        rows["c"]["n"] = 160
        with self.assertRaisesRegex(ValueError, "Mixed samples"):
            study.frontier(rows)

    def test_malformed_groups(self):
        rows = study.records("groups.csv")
        for broken in (rows[:-1], rows + rows[:1],
                       *([dict(rows[0], **edit)] + rows[1:] for edit in
                         [dict(usd=""), dict(usd="NaN"), dict(hits=11), dict(reference=8),
                          dict(cache_read=2), dict(missing_ref=1), dict(status="ok")])):
            with self.assertRaises(ValueError):
                study.load_groups(broken)
        with tempfile.TemporaryDirectory() as root:
            (Path(root)/"groups.csv").write_text("unreviewed")
            with self.assertRaisesRegex(ValueError, "Changed study evidence"):
                study.records("groups.csv", Path(root))

    def test_offline_delivery(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)/"output"
            study.report(out)
            text = (out/"index.html").read_text()
            data = json.loads(text.split("const detail=")[1].split("; const source=")[0])["points"]
            self.assertEqual(len(data), 44)
            self.assertEqual(sum("matched" in r for r in data), 10)
            self.assertIn("254–255 / 311", text)
            self.assertNotRegex(text, r"__[A-Z]+__|/Users/|/Volumes/|https?://|file://")
            with (out/"overlap.csv").open() as f:
                pairs = list(csv.DictReader(f))
            self.assertEqual(len(pairs), 36)
            p = next(r for r in pairs if r["first"] == "O-low" and r["second"] == "M-medium")
            self.assertEqual((p["first_only"], p["second_only"], p["missed_by_both"]), ("15", "20", "8"))
            with self.assertRaises(FileExistsError):
                study.report(out)

    def test_registry_connects_method_and_local_evidence(self):
        root = study.ROOT.parents[2]
        graph = json.loads((root/"wiki/graph.json").read_text())
        nodes = {n["id"]: n for n in graph["nodes"]}
        method = "photo-select-model-comparison"
        edges = {(e["from"], e["to"]): e for e in graph["edges"]}
        self.assertEqual(len(nodes), len(graph["nodes"]))
        for source in (graph["rootId"], "photo-select-rfc-0018"):
            edge = edges[source, method]
            self.assertEqual((edge["type"], edge["layer"]), ("uses_method", "semantic"))
            path = (root/nodes[source]["path"]).parent / edge["href"]
            self.assertEqual(path.resolve(), root/nodes[method]["path"])
        prefix = "https://github.com/openhouse/photo-select/blob/feature/open-weights/"
        for suffix in ("groups", "pairs", "spec", "skill", "eval", "pilot"):
            target = "source.study-" + suffix
            edge = edges[method, target]
            self.assertEqual((edge["type"], edge["layer"]), ("uses_source", "evidence"))
            self.assertEqual(edge["href"], nodes[target]["url"])
            self.assertTrue(edge["href"].startswith(prefix))
            self.assertTrue((root/edge["href"][len(prefix):]).is_file())
