"""Reconcile private historical comparisons with later observations. This tool reads evidence files only."""
import argparse
from collections import Counter, defaultdict
import gzip
import hashlib
import json
from pathlib import Path, PurePosixPath
from statistics import median
import sys

from apfs_historical_repair import assess, is_digest, require, unique_keys

# Names used in the earlier directory comparison and the native exchange receipt.
FIELDS = {
    "inode": "inode", "changeTimeNs": "changeTimeNs", "creationTimeNs": "birth",
    "modificationTimeNs": "modified", "dataBytes": "dataBytes", "cloneID": "cloneID",
    "links": "links", "mode": "mode", "uid": "uid", "gid": "gid", "bsdFlags": "flags",
    "xattrFingerprint": "attrs", "aclFingerprint": "acl", "device": "device",
    "resourceForkBytes": "resourceForkBytes", "allocatedDataBytes": "allocated", "privateBytes": "private",
    "addedNs": "added", "accessedNs": "accessed", "backupNs": "backup",
}
PINS = ("inode", "changeTimeNs", "creationTimeNs", "modificationTimeNs", "dataBytes", "cloneID",
        "links", "mode", "uid", "gid", "bsdFlags", "xattrFingerprint", "aclFingerprint")
FULL_COMPARISONS = {"direct full-file SHA-256 comparison",
                    "two independent full-file SHA-256 reads, rechecked by file identity"}
SECURITY = ("uid", "gid", "mode", "bsdFlags", "xattrFingerprint", "aclFingerprint")


def from_receipt(obs):
    result = {key: obs[value] for key, value in FIELDS.items() if value != "attrs"}
    encoded = json.dumps(obs["xattrs"], sort_keys=True, separators=(",", ":")).encode()
    result["xattrFingerprint"] = hashlib.sha256(encoded).hexdigest()
    return result


def label(text):
    return isinstance(text, str) and text and "\0" not in text and not text.startswith("/") and all(
        part not in ("", ".", "..") for part in text.split("/"))


def parse(data):
    return json.loads(data, object_pairs_hook=unique_keys)


def recent_release_rates(records, method, window=8, minimum_files=32):
    """Compare recent verified work performed with the same release procedure."""
    require(isinstance(method, str) and method and type(window) is int and window >= 2
            and type(minimum_files) is int and minimum_files > 0, "invalid comparison window")
    by_workflow = defaultdict(list)
    seen = set()
    for row in records:
        if row.get("method") != method or row.get("independentlyVerified") is not True:
            continue
        receipt = row["independentSHA256"]
        require(is_digest(receipt) and receipt not in seen, "repeated or missing independent release")
        seen.add(receipt)
        require(all(type(row[k]) is int for k in ("files", "privateBytes", "startedNs", "finishedNs"))
                and row["files"] > 0 and row["privateBytes"] >= 0 and 0 < row["startedNs"] < row["finishedNs"]
                and isinstance(row["workflow"], str) and row["workflow"], "invalid batch size or timing")
        if row["files"] >= minimum_files:
            by_workflow[row["workflow"]].append(row)
    result = []
    for workflow, candidates in by_workflow.items():
        sample = sorted(candidates, key=lambda r: (r["finishedNs"], r["independentSHA256"]))[-window:]
        if len(sample) < 2:
            continue
        amounts = [r["privateBytes"] for r in sample]
        seconds = [(r["finishedNs"] - r["startedNs"]) / 1e9 for r in sample]
        result.append(dict(workflow=workflow, batches=len(sample), files=sum(r["files"] for r in sample),
                           privateBytes=sum(amounts), batchSeconds=sum(seconds),
                           decimalMBPerMinute=round(60 * sum(amounts) / sum(seconds) / 1e6, 1),
                           medianBatchMBPerMinute=round(median(60*b/s/1e6 for b,s in zip(amounts, seconds)), 1),
                           independentReceipts=[r["independentSHA256"] for r in sample]))
    return sorted(result, key=lambda r: (-r["decimalMBPerMinute"], r["workflow"]))


def load_completed(directories, volume, device):
    result, retired_inodes, retired_groups = {}, set(), set()
    for root in directories:
        raw = (root / "baseline.json").read_bytes()
        base = parse(raw)
        require(base["volume"] == volume and base["device"] == device and label(base["directory"]),
                "completed batch belongs to a different mount or archive")
        before = parse((root / "verified-before-release.json").read_bytes())
        after = parse((root / "verified-after-release.json").read_bytes())
        decision = root / "operator-decision.json"
        assess(base, hashlib.sha256(raw).hexdigest(), before, after,
               parse(decision.read_bytes()) if decision.exists() else None)
        for entry in after["files"]:
            name = entry["name"]
            path = str(PurePosixPath(base["directory"]) / name)
            original = base["files"][name]["target"]
            require(path not in result and original["inode"] not in retired_inodes
                    and original["cloneID"] not in retired_groups, "original allocation claimed twice")
            retired_inodes.add(original["inode"])
            retired_groups.add(original["cloneID"])
            states = entry["observations"]
            result[path] = (original["sha256"], from_receipt(original), from_receipt(states["source"]),
                            from_receipt(states["replacement"]))
    return result


def matches(previous, current, device):
    if not isinstance(previous, dict) or not isinstance(current, dict):
        return False
    numbers = [k for k in FIELDS if k not in ("xattrFingerprint", "aclFingerprint")]
    return (all(type(current.get(k)) is int for k in numbers)
            and all(type(previous.get(k)) is type(current[k]) and previous[k] == current[k] for k in PINS)
            and is_digest(current["xattrFingerprint"]) and is_digest(current["aclFingerprint"])
            and current["device"] == device and current["links"] == 1 and current["inode"] > 0
            and current["cloneID"] > 0 and current["dataBytes"] > 0
            and current["resourceForkBytes"] == current["bsdFlags"] == 0
            and 0 <= current["privateBytes"] <= current["allocatedDataBytes"])


def counters():
    return {"preflightCandidates": {"files": 0, "privateBytes": 0},
            "verifiedCompleted": {"files": 0, "privateBytes": 0}, "holds": Counter()}


def reconcile(rows, live, volume, completed):
    device = live["device"]
    require(volume and live["volume"] == volume and type(device) is int and device > 0, "wrong volume or device")
    directories = live["targetDirectories"]
    require(isinstance(directories, list) and all(label(p) for p in directories), "missing target directories")
    directories = set(directories)
    paths = live["files"]
    require(isinstance(paths, dict), "missing current observations")
    reserved_inodes, reserved_groups = set(), set()
    def reserve(obs):
        require(all(type(obs.get(k)) is int and obs[k] > 0 for k in ("inode", "cloneID")), "invalid reservation")
        reserved_inodes.add(obs["inode"])
        reserved_groups.add(obs["cloneID"])
    require(isinstance(live["reserved"], list), "missing protected allocations")
    for obs in live["reserved"]:
        reserve(obs)
    for _, _, keeper, replacement in completed.values():
        reserve(keeper)
        reserve(replacement)
    seen, inodes, groups = set(), Counter(), Counter()
    for row in rows:
        dst, src = row["target"], row["source"]
        require(label(dst) and label(src) and dst not in seen, "invalid or repeated inventory path")
        seen.add(dst)
        if "sourceObservation" in row:
            reserve(row["sourceObservation"])
        current_source = paths.get(src)
        if current_source is not None and "error" not in current_source:
            reserve(current_source)
        old = row.get("targetObservation", {})
        if old:
            inodes[old["inode"]] += 1
            groups[old["cloneID"]] += 1
    require(completed.keys() <= seen, "completed archive absent from this inventory")

    def classify(row):
        dst, src = row["target"], row["source"]
        old, prior = row.get("targetObservation", {}), row.get("sourceObservation", {})
        now, keeper = paths.get(dst), paths.get(src)
        if dst in completed:
            digest, original, retained, replacement = completed[dst]
            if (digest == row.get("sha256") and matches(old, original, device) and matches(prior, retained, device)
                    and old.get("privateBytes") == row.get("privateBytes") == original["privateBytes"]
                    and matches(replacement, now, device) and matches(retained, keeper, device)
                    and all(now[k] == replacement[k] and keeper[k] == retained[k] for k in FIELDS)):
                return "verifiedCompleted", original["privateBytes"]
            return "completed evidence changed", 0
        if row["state"] != "metadata match":
            return row["state"] if row["state"] in ("held", "metadata differs", "retained keeper") else "unscreened or unverified", 0
        path = PurePosixPath(dst)
        if (str(path.parent) not in directories or path.suffix.lower() not in (".jpg", ".jpeg")
                or any(p.startswith(".") or p.lower().endswith(".photoslibrary") for p in path.parts)):
            return "outside named downstream JPEGs", 0
        if (row.get("proof") not in FULL_COMPARISONS or not is_digest(row.get("sha256"))
                or not matches(old, now, device) or not matches(prior, keeper, device)):
            return "missing or changed observations", 0
        if (not all(now[k] == keeper[k] for k in ("dataBytes", *SECURITY)) or now["privateBytes"] <= 0
                or not (now["privateBytes"] == now["allocatedDataBytes"] == old.get("privateBytes")
                        == old.get("allocatedDataBytes") == row.get("privateBytes"))):
            return "metadata or private allocation differs", 0
        if (now["inode"] in reserved_inodes or now["cloneID"] in reserved_groups
                or inodes[now["inode"]] != 1 or groups[now["cloneID"]] != 1):
            return "reserved or repeated allocation", 0
        return "preflightCandidates", now["privateBytes"]

    total, by_group = counters(), {}
    for row in rows:
        status, amount = classify(row)
        group = by_group.setdefault(row["cohort"], counters())
        for entry in (total, group):
            if amount:
                entry[status]["files"] += 1
                entry[status]["privateBytes"] += amount
            else:
                entry["holds"][status] += 1
    return dict(total, groups=by_group)


def open_text(path):
    return gzip.open(path, "rt", encoding="utf-8") if path.suffix == ".gz" else path.open(encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inventory", type=Path, help="previous full-file comparisons, JSONL or JSONL.gz")
    parser.add_argument("observations", type=Path, help="private native observation packet, JSON or JSON.gz")
    parser.add_argument("--volume", required=True, help="UUID read from the intended mounted volume")
    parser.add_argument("--completed", type=Path, action="append", default=[], help="directory of verified repair receipts")
    args = parser.parse_args()
    try:
        with open_text(args.observations) as stream:
            live = parse(stream.read())
        raw = args.inventory.read_bytes()
        require(live["inventorySha256"] == hashlib.sha256(raw).hexdigest(), "different inventory bytes")
        data = gzip.decompress(raw) if args.inventory.suffix == ".gz" else raw
        rows = [parse(line) for line in data.splitlines() if line.strip()]
        completed = load_completed(args.completed, args.volume, live["device"])
        print(json.dumps(reconcile(rows, live, args.volume, completed), indent=2))
    except (OSError, ValueError, KeyError, TypeError, AttributeError, EOFError) as error:
        print(f"Continuation inventory held: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
