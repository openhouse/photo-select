import csv
import io
import tempfile
import unittest
import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path

import model_study as m
from import_study import encode


class StudyTest(unittest.TestCase):
    def setUp(self):
        self.data = m.archived()
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.out = Path(self.tmp.name)
        self.file = self.out / "new.csv"
        self.key = ("future-vision", "high", "batch", "run2")

    def test_legacy_frame_numbers(self):
        frames = [i for g in m.MATCHED for i in m.frames(g)]
        self.assertEqual(len(set(frames)), 160)
        self.assertEqual(len({i.split(":")[1] for i in frames}), 150)
        counts = Counter(r["status"] for rows in self.data.values() for r in rows.values())
        self.assertEqual(counts, dict(ok=439, invalid=1, capacity=7, recovered=1))

    def test_perfect_reference_excluded_and_repeat_separate(self):
        complete = m.compare(self.data, m.MATCHED)
        self.assertEqual(sum(v["frontier"] for v in complete.values()), 7)
        self.assertFalse(complete[m.REFERENCE]["frontier"])
        repeat = (*m.REFERENCE[:3], "repeat")
        self.assertNotIn(repeat, complete)
        row = m.compare(self.data, ["S1", "S5", "S7", "S9"])[repeat]
        self.assertEqual((row["hits"], row["reference"], row["kept"]), (26, 28, 27))

    def test_partial_then_complete_new_model(self):
        m.template(self.file, self.key)
        extra = m.load([self.file])
        self.assertEqual(len(m.compare({**self.data, **extra}, m.MATCHED)), 24)
        rows = list(extra[self.key].values())
        for r in rows:
            r.update(decisions="K"*10, input_tokens="1000", cache_read="0",
                     cache_write="0", output_tokens="100", base_usd="0.02", status="ok")
        finished = self.out / "complete.csv"
        m.write(finished, rows)
        updated = m.compare({**self.data, **m.load([finished])}, m.MATCHED)
        v = updated[self.key]
        self.assertEqual((len(updated), v["hits"], v["extras"], v["recall"]), (25, 105, 55, 1))
        self.assertTrue(v["frontier"])
        with self.assertRaises(FileExistsError):
            m.template(self.file, self.key)

    def test_invalid_or_repeated_rows(self):
        m.template(self.file, self.key)
        with self.assertRaises(ValueError):
            m.load([self.file, self.file])
        r = next(iter(m.load([self.file])[self.key].values()))
        for i, change in enumerate([dict(input_sha256="wrong"), dict(status="ok"),
                                    dict(model="=bad"), dict(decisions="KK"), dict(base_usd="nan")]):
            path = self.out / str(i)
            m.write(path, [{**r, **change}])
            with self.assertRaises(ValueError):
                m.load([path])

    def test_private_import_in_input_order(self):
        pair = [dict(filename="b", decision="keep"), dict(filename="a", decision="aside")]
        self.assertEqual(encode(["a", "b"], pair), "AK")
        with self.assertRaises(ValueError):
            encode(["a", "b"], pair[:1]*2)

    def test_rendered_reports(self):
        folder = self.out / "report"
        m.report(self.data, folder)
        self.assertEqual(ET.parse(folder / "frontier.svg").getroot().tag, "{http://www.w3.org/2000/svg}svg")
        self.assertEqual((folder / "index.html").read_text().count('data-point="'), 24)
        self.assertIn("112 to 119 of 127", (folder / "bounds.txt").read_text())
        pairs = list(csv.DictReader(io.StringIO((folder / "pairs.csv").read_text())))
        self.assertEqual(len(pairs), 276)
        pair = next(r for r in pairs if r["left"].startswith("gpt-6-luna max ")
                    and r["right"].startswith("mimo-v2.6-flash "))
        self.assertEqual([pair[k] for k in ("hits", "left_only_hits", "right_only_hits")], ["98", "11", "11"])
        with self.assertRaises(FileExistsError):
            m.report(self.data, folder)
