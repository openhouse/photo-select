"""Reconcile two independently observed path rosters and decide whether a repair pass closed."""
import argparse
import json
from pathlib import Path

from apfs_historical_repair import is_digest, unique_keys


def ordered(rows):
    previous = None
    for key, generation in rows:
        if previous is not None and key <= previous:
            raise ValueError("duplicate or unsorted census path")
        previous = key
        yield key, generation


def differences(expected, recorded):
    """Merge sorted (path, generation) streams. A rename has two distinct path outcomes."""
    fresh, old = iter(ordered(expected)), iter(ordered(recorded))
    a, b = next(fresh, None), next(old, None)
    while a is not None or b is not None:
        if b is None or (a is not None and a[0] < b[0]):
            yield "new", a[0], a[1], None
            a = next(fresh, None)
        elif a is None or b[0] < a[0]:
            yield "removed", b[0], None, b[1]
            b = next(old, None)
        else:
            if a[1] != b[1]:
                yield "changed", a[0], a[1], b[1]
            a, b = next(fresh, None), next(old, None)


def shares_with_keeper(target, keeper, target_group, keeper_group, private, links):
    """Both stable generations have (device, inode, length, mtime, ctime)."""
    return (len(target) == len(keeper) == 5 and target[0] == keeper[0]
            and target[1] != keeper[1] and target[2] == keeper[2]
            and type(target_group) is int and type(keeper_group) is int
            and target_group > 0 and target_group == keeper_group
            and type(private) is int and private == 0 and type(links) is int and links == 1)


def private_curation_route(folder, documented_runs):
    """A managed Photo Select image can have a separately verified repair workflow."""
    parts = folder.split("/")
    if len(parts) < 4 or parts[:2] != [".photo-select", "runs"] or parts[3] != "images":
        return None
    if parts[2] in documented_runs and (len(parts) == 4 or
            len(parts) == 5 and parts[4] in ("_keep", "_level-001")):
        return "documented private workflow"
    return "needs workflow evidence"


def decision(proof, counts):
    allowed = {"sharing", "different", "protected", "held", "pending"}
    if counts.keys() - allowed or any(type(n) is not int or n < 0 for n in counts.values()):
        raise ValueError("invalid per-path outcome counts")
    for field in ("gaps", "expectedPaths"):
        if type(proof.get(field)) is not int or proof[field] < 0:
            raise ValueError("invalid survey count for " + field)
    if (any(proof.get(field) is not True for field in
            ("censusComplete", "catalogCurrent", "eventHistoryComplete"))
            or type(proof.get("throughEvent")) is not int or proof["throughEvent"] < 0
            or not is_digest(proof.get("rosterSHA256"))
            or proof["rosterSHA256"] != proof.get("outcomesSHA256")
            or sum(counts.values()) != proof["expectedPaths"]):
        return "repeat survey"
    if counts.get("pending"):
        return "work remains"
    if proof["gaps"] or counts.get("held"):
        return "accounted with exceptions"
    return "verified through cutoff"


def verify_report(report):
    actual = decision(report["proof"], report["counts"])
    if actual != report["decision"]:
        raise ValueError("declared result disagrees with the closing evidence")
    return actual


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report", type=Path)
    args = parser.parse_args()
    report = json.loads(args.report.read_bytes(), object_pairs_hook=unique_keys)
    print(verify_report(report))
