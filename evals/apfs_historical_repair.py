#!/usr/bin/env python3
"""Audit a historical JPEG repair from private JSON receipts. This command only reads files."""
import argparse
import hashlib
import json
import re
import sys
from pathlib import Path

PROVENANCE = "com.apple.provenance"
DECISION = "allow macOS-assigned file provenance"
DATES = ("birth", "modified", "added", "accessed", "backup")
SECURITY = ("mode", "uid", "gid", "flags", "acl")
EDITION = ("device", "dataBytes", "sha256", *DATES, *SECURITY)
IDENTITY = ("inode", "links", "cloneID")
CONTEXT = {"sourceMembers", "targetMembers", "sourceControls", "targetControls"}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def is_digest(value):
    return isinstance(value, str) and re.fullmatch(r"[0-9a-f]{64}", value) is not None


def preserved_keeper_fork(keeper, reopened_keeper, original, replacement):
    """Check the actual bytes of a keeper's extra fork and a forkless destination on both sides."""
    key = "com.apple.ResourceFork"
    length = keeper.get("resourceForkBytes")
    fingerprint = keeper.get("xattrs", {}).get(key)
    require(type(length) is int and length > 0 and is_digest(fingerprint), "unverified keeper resource fork")
    require(all(k in keeper and keeper[k] == reopened_keeper.get(k)
                for k in ("device", "inode", "changeTimeNs", "resourceForkBytes"))
            and reopened_keeper.get("xattrs", {}).get(key) == fingerprint, "keeper resource fork changed")
    for target in (original, replacement):
        require(target.get("device") == keeper["device"] and target.get("resourceForkBytes") == 0
                and isinstance(target.get("xattrs"), dict) and key not in target["xattrs"],
                "destination has a resource fork of its own")
    require(len({keeper["inode"], original.get("inode"), replacement.get("inode")}) == 3
            and all(type(r.get("inode")) is int and r["inode"] > 0 for r in (keeper,original,replacement))
            and replacement.get("cloneID") == keeper.get("cloneID")
            and type(keeper.get("cloneID")) is int and keeper["cloneID"] > 0
            and replacement.get("private") == 0, "data-fork sharing or distinct identity unverified")


def same(left, right, keys):
    return all(left[k] == right[k] for k in keys)


def observation(record, device):
    require(isinstance(record, dict), "missing file observation")
    for key in (*IDENTITY, "device", "dataBytes", "allocated", "private", "resourceForkBytes",
                "mode", "uid", "gid", "flags", "changeTimeNs", *DATES):
        require(type(record.get(key)) is int, f"missing or invalid {key}")
    require(record["device"] == device and record["inode"] > 0 and record["cloneID"] > 0,
            "unbound file or clone identity")
    require(record["links"] == 1 and record["resourceForkBytes"] == record["flags"] == 0,
            "ineligible link, fork or flag")
    require(record["dataBytes"] > 0 and 0 <= record["private"] <= record["allocated"],
            "invalid allocation")
    require(is_digest(record.get("sha256")) and is_digest(record.get("acl")), "missing content or ACL digest")
    attrs = record.get("xattrs")
    require(isinstance(attrs, dict) and all(k and is_digest(v) for k, v in attrs.items()),
            "missing extended attribute observations")
    return record


def changed_provenance(previous, current, allowed):
    differences = {key for key in previous.keys() | current.keys() if previous.get(key) != current.get(key)}
    if not differences:
        return False
    require(allowed and differences == {PROVENANCE} and PROVENANCE in previous and PROVENANCE in current,
            "extended attributes differ outside the recorded decision")
    return True


def archived_provenance(history, previous, replacement, decision_digest):
    """Verify a recoverable private copy of both OS records for this exact exchange."""
    require(is_digest(decision_digest) and isinstance(history, dict)
            and history.get("decisionSha256") == decision_digest, "private provenance decision differs")
    require(history.get("oldID") == previous["inode"] and history.get("newID") == replacement["inode"]
            and previous["inode"] != replacement["inode"] and previous["device"] == replacement["device"]
            and history.get("oldCtime") == previous["changeTimeNs"], "private provenance identities differ")
    for key, observation in (("oldHex", previous), ("newHex", replacement)):
        value = history.get(key)
        require(isinstance(value, str) and re.fullmatch(r"(?:[0-9a-f]{2})+", value),
                "missing private provenance bytes")
        require(hashlib.sha256(bytes.fromhex(value)).hexdigest() == observation["xattrs"].get(PROVENANCE),
                "private provenance digest differs")


def assess(baseline, baseline_digest, before, after=None, decision=None):
    files = baseline["files"]
    require(isinstance(files, dict) and files and all(
        n and "/" not in n and "\0" not in n and n.lower().endswith((".jpg", ".jpeg")) for n in files
    ), "invalid historical JPEG membership")
    volume, directory, device = (baseline[k] for k in ("volume", "directory", "device"))
    require(is_digest(baseline_digest) and isinstance(volume, str) and volume and isinstance(directory, str)
            and directory and type(device) is int and device > 0, "missing baseline identity")
    context = baseline["context"]
    require(isinstance(context, dict) and set(context) == CONTEXT and all(map(is_digest, context.values())),
            "missing directory or control-file fingerprints")
    if decision is not None:
        require(decision.get("decision") == DECISION and decision.get("baselineSha256") == baseline_digest
                and decision.get("volumeUUID") == volume and decision.get("folder") == directory
                and type(decision.get("targetCount")) is int and decision["targetCount"] == len(files),
                "operator decision belongs to a different scope")

    old_ids, original_groups, keepers = set(), set(), {}
    verified_bytes = 0
    for pair in files.values():
        src = observation(pair["source"], device)
        old = observation(pair["target"], device)
        require(same(src, old, ("dataBytes", "sha256", *SECURITY, "xattrs")), "historical pair differs")
        require(old["private"] == old["allocated"] > 0 and old["cloneID"] != src["cloneID"],
                "original allocation is shared or unknown")
        require(old["inode"] not in old_ids and old["cloneID"] not in original_groups, "duplicate original allocation")
        prior = keepers.setdefault(src["inode"], src)
        require(same(prior, src, (*EDITION, *IDENTITY, "xattrs", "private", "allocated")), "inconsistent keeper")
        old_ids.add(old["inode"])
        original_groups.add(old["cloneID"])
        verified_bytes += old["private"]
    require(old_ids.isdisjoint(keepers) and original_groups.isdisjoint(k["cloneID"] for k in keepers.values()),
            "keeper overlaps a private original")

    staged = {}
    phases = [("before-release", before)]
    if after is not None:
        phases.append(("after-release", after))
    for phase, receipt in phases:
        retained = phase == "before-release"
        require(receipt["phase"] == phase and receipt["baselineSha256"] == baseline_digest
                and receipt["volume"] == volume and receipt["directory"] == directory, "wrong receipt scope or phase")
        require(receipt["context"] == context, "archive membership or control files changed")
        require(type(receipt["stagedOriginalCount"]) is int and
                receipt["stagedOriginalCount"] == (len(files) if retained else 0), "incomplete release state")
        seen, clone_ids = set(), set()
        changed = 0
        for row in receipt["files"]:
            name = row["name"]
            require(name in files and name not in seen, "unexpected or repeated archive entry")
            seen.add(name)
            pair, actual = files[name], row["observations"]
            source, target = pair["source"], pair["target"]
            keeper = observation(actual["source"], device)
            live = observation(actual["replacement"], device)
            require(same(source, keeper, (*EDITION, *IDENTITY, "xattrs")), "retained source changed")
            require(same(target, live, EDITION), "replacement edition, dates or permissions changed")
            changed += changed_provenance(target["xattrs"], live["xattrs"], decision is not None)
            if decision and decision.get("archiveOriginalProvenance") and target["xattrs"].get(PROVENANCE) != live["xattrs"].get(PROVENANCE):
                archived_provenance(row.get("originHistory"), target, live, decision.get("historyDecisionSha256"))
            require(live["cloneID"] == keeper["cloneID"] and live["private"] == keeper["private"] == 0
                    and live["allocated"] == keeper["allocated"] > 0, "shared payload unverified")
            inode = live["inode"]
            require(inode not in old_ids and inode not in keepers and inode not in clone_ids,
                    "replacement reuses a file identity")
            clone_ids.add(inode)
            parked = actual["displaced"]
            if retained:
                parked = observation(parked, device)
                require(same(target, parked, (*EDITION, *IDENTITY, "allocated", "private", "xattrs")),
                        "displaced original changed")
                staged[name] = (inode, live["xattrs"], live["changeTimeNs"])
            else:
                require(parked is None and staged[name] == (inode, live["xattrs"], live["changeTimeNs"]),
                        "post-release replacement differs from verified exchange")
        require(seen == files.keys(), "missing archive entries")
    return {"phase": phases[-1][0], "files": len(files), "provenanceChanges": changed,
            "verifiedPrivateBytes": verified_bytes, "releasedPrivateBytes": verified_bytes if after is not None else 0}


def unique_keys(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "duplicate JSON key")
        result[key] = value
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", type=Path)
    parser.add_argument("before_release", type=Path)
    parser.add_argument("--after-release", type=Path)
    parser.add_argument("--decision", type=Path, help="explicit operator decision for this baseline")
    args = parser.parse_args()
    def parse(data):
        return json.loads(data, object_pairs_hook=unique_keys)
    try:
        raw_baseline = args.baseline.read_bytes()
        before = parse(args.before_release.read_bytes())
        after = parse(args.after_release.read_bytes()) if args.after_release else None
        decision = parse(args.decision.read_bytes()) if args.decision else None
        if args.after_release:
            require(isinstance(after, dict), "missing after-release record")
        if args.decision:
            require(isinstance(decision, dict), "missing decision")
        result = assess(parse(raw_baseline), hashlib.sha256(raw_baseline).hexdigest(), before, after, decision)
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        print(f"Historical repair held: {error}", file=sys.stderr)
        return 1
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    sys.exit(main())
