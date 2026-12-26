"""Audit name-independent keeper coverage from a private inventory and native observations.

Every indexed edition belongs in the catalog, including editions awaiting a full
read. The census includes a row for each same-length downstream regular path.
An observation and the generation it describes travel together. Input is JSONL.
"""
import argparse
from collections import Counter, defaultdict
import hashlib
import json
from pathlib import Path

from apfs_historical_repair import is_digest, require, unique_keys


def relative(name):
    return isinstance(name, str) and "\0" not in name and all(
        part not in ("", ".", "..") for part in name.split("/"))


def generation(row):
    # Volume UUID, device, inode, data-fork length, modification and change times.
    g = row["generation"]
    require(isinstance(g, list) and len(g) == 6 and isinstance(g[0], str) and g[0]
            and all(type(v) is int for v in g[1:]) and min(g[1:3]) > 0 and g[3] >= 0,
            "invalid file generation")
    return tuple(g)


def digest(row, gen):
    observation = row.get("observation")
    if (not observation or observation.get("generation") != list(gen)
            or not is_digest(observation.get("sha256"))):
        return None
    return observation["sha256"]


def roster_digest(entries):
    hashed = hashlib.sha256()
    for entry in sorted(entries):
        hashed.update(json.dumps(entry, ensure_ascii=True, separators=(",", ":")).encode() + b"\n")
    return hashed.hexdigest()


class Catalog:
    def __init__(self, rows, volume):
        self.volume = volume
        self.devices = set()
        self.sizes = Counter()
        self.verified = Counter()
        self.byteseq = defaultdict(list)
        self.editions = {}
        self.identities = defaultdict(set)
        self.unknown_lengths = 0
        for r in rows:
            key = (r["asset"], r["resource"])
            require(isinstance(key[0], str) and key[0] and relative(key[1]) and key not in self.editions,
                    "invalid or duplicate catalog edition")
            self.editions[key] = r
            if r.get("generation") is None:
                self.unknown_lengths += 1
                continue
            g = generation(r)
            require(g[0] == volume, "catalog spans volumes")
            self.devices.add(g[1])
            require(len(self.devices) == 1, "catalog mixes mounted devices")
            self.identities[g[:3]].add(g)
            self.sizes[g[3]] += 1
            sha = digest(r, g)
            if sha:
                self.verified[g[3]] += 1
                self.byteseq[g[3], sha].append(key)

    def match(self, row):
        require(relative(row["path"]), "invalid downstream path")
        g = generation(row)
        if g[0] != self.volume or g[1] not in self.devices:
            return "other volume", 0
        if "presentGeneration" in row and row["presentGeneration"] != list(g):
            return "census generation superseded", 0
        if g[:3] in self.identities:
            return ("keeper identity" if g in self.identities[g[:3]] else "keeper generation differs"), 0
        size = g[3]
        complete = self.unknown_lengths == 0 and self.verified[size] == self.sizes[size]
        if not self.sizes[size] and not self.unknown_lengths:
            return "different length", 0
        sha = digest(row, g)
        if not sha:
            return "awaiting a full comparison", 0
        matches = self.byteseq.get((size, sha), ())
        retained = False
        require(type(row.get("requiresBinding")) is bool, "missing producer classification")
        tag = row["observation"].get("renditionTag")
        if tag is not None:
            if not isinstance(tag, dict) or tag.get("sha256") != sha:
                return "rendition tag differs", 0
            edition = (tag.get("assetId"), tag.get("resource"))
            if not all(isinstance(v, str) for v in edition) or edition not in matches:
                return "rendition tag differs", 0
            matches = [edition]
        if row["requiresBinding"]:
            b = row.get("binding")
            if not isinstance(b, list) or len(b) != 2 or not all(isinstance(v, str) for v in b):
                return "missing producer edition", 0
            key = tuple(b)
            if key not in matches:
                bound = self.editions.get(key)
                if not bound or not bound.get("generation") or not digest(bound, generation(bound)):
                    return "awaiting producer edition", 0
                history = row.get("retainedEdition")
                older = [edition for edition in matches if edition[0] == key[0]]
                if (not complete or digest(bound, generation(bound)) == sha
                        or not isinstance(history, dict) or len(older) != 1
                        or history.get("generation") != list(g)
                        or history.get("resource") != older[0][1] or history.get("selectedResource") != key[1]
                        or history.get("role") not in ("retained-album", "retained-export-all")
                        or not is_digest(history.get("albumMetadataSha256"))):
                    return "producer edition differs", 0
                key = older[0]
                retained = True
        else:
            if not complete:
                return "incomplete size bucket", 0
            if not matches:
                return "different bytes", 0
            if len(matches) != 1:
                return "multiple library editions", 0
            key, = matches
        if row.get("protected") is not False:
            return "protected or unclassified location", 0
        obs = row["observation"]
        if obs.get("links") != 1 or obs.get("fork") != 0 or obs.get("flags") != 0:
            return "link, fork, or metadata needs review", 0
        keeper = self.editions[key]["observation"]
        if any(type(record.get("cloneId")) is not int or record["cloneId"] <= 0
               for record in (keeper, obs)):
            return "allocation unverified", 0
        private, allocated = obs.get("privateBytes"), obs.get("allocatedBytes")
        if type(private) is not int or type(allocated) is not int or not 0 <= private <= allocated:
            return "allocation unverified", 0
        if private == 0 and obs["cloneId"] == keeper["cloneId"]:
            return "already shares with keeper", 0
        if private != allocated or not private:
            return "shared allocation needs group review", 0
        return ("retained edition candidate for preflight" if retained else "candidate for preflight"), private


def summarize(catalog, rows, census):
    counts = Counter()
    distinct = {}
    paths = {}
    require(census["volume"] == catalog.volume and type(census["candidatePaths"]) is int
            and census["candidatePaths"] >= 0, "invalid census binding")
    for row in rows:
        name = row["path"]
        require(name not in paths, "duplicate census path")
        paths[name] = generation(row)
        state, private = catalog.match(row)
        counts[state] += 1
        if private:
            key = generation(row)
            require(key not in distinct, "single-link allocation appears at multiple paths")
            distinct[key] = private
    require(len(paths) == census["candidatePaths"], "census path count differs")
    require(census.get("pathGenerationSha256") == roster_digest(paths.items()),
            "census path or generation differs")
    require(census.get("indexSha256") == roster_digest(
        (key, r.get("generation")) for key, r in catalog.editions.items()),
        "catalog differs from indexed edition roster")
    finished = census.get("walkComplete") is True and census.get("changesReconciled") is True
    gaps = census.get("gaps")
    require(type(gaps) is int and gaps >= 0, "invalid coverage gaps")
    return dict(indexedEditions=len(catalog.editions), verifiedEditions=sum(catalog.verified.values()),
                directoryCoverageComplete=finished and gaps == 0, coverageGaps=gaps,
                candidatePaths=len(paths), outcomes=dict(sorted(counts.items())),
                privateBytesForPreflight=sum(distinct.values()))


def lines(path):
    with path.open(encoding="utf8") as stream:
        for line in stream:
            if line.strip():
                yield json.loads(line, object_pairs_hook=unique_keys)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("census", type=Path)
    p.add_argument("catalog", type=Path)
    p.add_argument("candidates", type=Path)
    a = p.parse_args()
    census = json.loads(a.census.read_text(), object_pairs_hook=unique_keys)
    result = summarize(Catalog(lines(a.catalog), census["volume"]), lines(a.candidates), census)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
