"""Small independent cases for full-volume matching and accounting."""
import unittest

from apfs_keeper_coverage import Catalog, roster_digest, summarize


def record(ino, *, sha="a", size=11, clone=None, private=4096):
    g = ["volume-a", 7, ino, size, 100, 200]
    observation = dict(generation=g.copy(), sha256=sha * 64, cloneId=clone or ino,
                       privateBytes=private, allocatedBytes=4096, flags=0, fork=0, links=1)
    return dict(generation=g, observation=observation)


def source(ino, **kw):
    return dict(record(ino, **kw), asset=f"asset-{ino}", resource=f"library/{ino}.jpg")


def candidate(path, ino=20, **kw):
    return dict(record(ino, **kw), path=path, protected=False, requiresBinding=False)


class Coverage(unittest.TestCase):
    def setUp(self):
        self.sources = [source(1)]
        self.catalog = Catalog(self.sources, "volume-a")

    def census(self, rows):
        return dict(volume="volume-a", candidatePaths=len(rows), walkComplete=True, gaps=0,
                    changesReconciled=True, pathGenerationSha256=roster_digest(
                        (r["path"], r["generation"]) for r in rows), indexSha256=roster_digest(
                        ((r["asset"], r["resource"]), r["generation"]) for r in self.sources))

    def test_renamed_hidden_extensionless_deep_matches(self):
        rows = [candidate(".arrangements/_keep/_keep/selected"),
                candidate("elsewhere/image.jpg", 21, sha="b"),
                candidate("different length", 22, size=999), candidate("known clone", 23, clone=1, private=0)]
        truth = self.census(rows)
        result = summarize(self.catalog, reversed(rows), truth)
        self.assertEqual(result["outcomes"], {"candidate for preflight":1, "different bytes":1,
                                              "different length":1, "already shares with keeper":1})
        self.assertEqual(result["privateBytesForPreflight"], 4096)
        self.assertTrue(result["directoryCoverageComplete"])
        self.assertFalse(summarize(self.catalog, rows, dict(truth, gaps=1))["directoryCoverageComplete"])
        self.assertFalse(summarize(self.catalog, rows, dict(truth, changesReconciled=False))["directoryCoverageComplete"])

    def test_binding_and_edition_ambiguity(self):
        r = candidate("export/photo")
        catalog = Catalog([source(1), source(2)], "volume-a")
        self.assertEqual(catalog.match(r)[0], "multiple library editions")
        r.update(requiresBinding=True)
        self.assertEqual(catalog.match(r)[0], "missing producer edition")
        r.update(binding=["asset-1", "library/1.jpg"])
        self.assertEqual(catalog.match(r), ("candidate for preflight", 4096))
        r["observation"]["sha256"] = "b" * 64
        self.assertEqual(catalog.match(r)[0], "producer edition differs")

    def test_existing_rendition_tag_can_resolve_identical_library_editions(self):
        catalog = Catalog([source(1), source(2)], "volume-a")
        row = candidate("outside/renamed")
        tag = dict(assetId="asset-2", resource="library/2.jpg", sha256="a" * 64)
        row["observation"]["renditionTag"] = tag
        self.assertEqual(catalog.match(row), ("candidate for preflight", 4096))
        row.update(requiresBinding=True, binding=["asset-1", "library/1.jpg"])
        self.assertEqual(catalog.match(row)[0], "producer edition differs")
        tag["sha256"] = "c" * 64
        self.assertEqual(catalog.match(row)[0], "rendition tag differs")

    def test_unread_edition_and_stale_fingerprints(self):
        stale_source = source(2)
        stale_source["generation"][5] += 1
        catalog = Catalog([source(1), stale_source], "volume-a")
        r = candidate("selection")
        self.assertEqual(catalog.match(r)[0], "incomplete size bucket")
        r.update(requiresBinding=True, binding=["asset-1","library/1.jpg"])
        self.assertEqual(catalog.match(r)[0], "candidate for preflight")
        r["generation"][4] += 1
        self.assertEqual(catalog.match(r)[0], "awaiting a full comparison")
        self.assertEqual(Catalog([source(1), dict(source(2), generation=None)], "volume-a").match(
            candidate("unknown length", size=5))[0], "incomplete size bucket")

    def test_storage_safety_and_multiple_paths(self):
        r = candidate("work")
        for fields, expected in [
            ({"links":2}, "link, fork, or metadata needs review"),
            ({"fork":16}, "link, fork, or metadata needs review"),
            ({"flags":4}, "link, fork, or metadata needs review"),
            ({"privateBytes":None}, "allocation unverified"),
            ({"privateBytes":1024}, "shared allocation needs group review"),
            ({"privateBytes":0}, "shared allocation needs group review"),
        ]:
            with self.subTest(fields=fields):
                self.assertEqual(self.catalog.match(dict(r, observation={**r["observation"], **fields})), (expected,0))
        self.assertEqual(self.catalog.match(dict(r, protected=True))[0], "protected or unclassified location")
        self.assertEqual(self.catalog.match(candidate("keeper hardlink", 1))[0], "keeper identity")
        stale=candidate("reused keeper ID",1)
        stale["generation"][5]+=1
        self.assertEqual(self.catalog.match(stale)[0], "keeper generation differs")
        self.assertEqual(self.catalog.match(dict(r,presentGeneration=None))[0], "census generation superseded")
        rows = [r, dict(r, path="second path")]
        with self.assertRaisesRegex(ValueError, "multiple paths"):
            summarize(self.catalog, rows, self.census(rows))

    def test_retained_edition_requires_same_asset_and_both_generation_bound_resources(self):
        prior = source(1)
        active = dict(source(2, sha="b"), asset=prior["asset"])
        catalog = Catalog([prior, active], "volume-a")
        row = candidate("album/images/frozen.jpg")
        row.update(requiresBinding=True, binding=[active["asset"], active["resource"]])
        proof = dict(role="retained-album", resource=prior["resource"], selectedResource=active["resource"],
                     generation=row["generation"].copy(), albumMetadataSha256="d"*64)
        self.assertEqual(catalog.match(row), ("producer edition differs", 0))
        self.assertEqual(catalog.match(dict(row, retainedEdition=proof)), ("retained edition candidate for preflight", 4096))
        for changes in [dict(resource=active["resource"]), dict(selectedResource="stale"), dict(generation=[]),
                        dict(albumMetadataSha256="invalid"), dict(role="album")]:
            self.assertEqual(catalog.match(dict(row, retainedEdition={**proof, **changes})), ("producer edition differs", 0))
        ambiguous = Catalog([prior, active, dict(source(3), asset=prior["asset"])], "volume-a")
        self.assertEqual(ambiguous.match(dict(row, retainedEdition=proof)), ("producer edition differs", 0))
        other = Catalog([dict(prior,asset="other asset"),active], "volume-a")
        self.assertEqual(other.match(dict(row, retainedEdition=proof)), ("producer edition differs", 0))

    def test_roster_rejects_substitution_even_if_count_agrees(self):
        rows = [candidate("file")]
        truth = self.census(rows)
        with self.assertRaisesRegex(ValueError, "path or generation"):
            summarize(self.catalog, [candidate("different")], truth)
        with self.assertRaisesRegex(ValueError, "catalog differs"):
            summarize(Catalog([source(12)], "volume-a"), rows, truth)
        with self.assertRaisesRegex(ValueError, "count differs"):
            summarize(self.catalog, [], truth)
        with self.assertRaisesRegex(ValueError, "invalid downstream"):
            self.catalog.match(candidate("../outside"))
