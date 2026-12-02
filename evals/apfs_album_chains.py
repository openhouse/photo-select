"""Reconcile album, export and working-photo releases with their original batches."""
import argparse
import json
from pathlib import Path
import sys

from apfs_historical_repair import is_digest, require, unique_keys
from apfs_shared_pair import paired_bytes


STAGES = ("album", "export", "working")


def chain_bytes(chains, batches):
    """Return measured bytes per stage. A receipt names each original exactly once."""
    require(chains and batches, "missing chain or batch evidence")
    members = {}
    old_groups = set()
    file_ids = set()
    keepers = {}
    space = {stage: 0 for stage in STAGES}
    for chain in chains:
        pair = chain["pair"]
        keeper = pair["keeper"]
        device = keeper["device"]
        paired_bytes(pair["originals"], pair["lastOriginal"], pair["replacements"], keeper, pair["releasedBytes"])
        keeper_key = (device, keeper["inode"])
        signature = (keeper["cloneID"], keeper["sha256"])
        require(keepers.setdefault(keeper_key, signature) == signature, "one keeper has conflicting evidence")
        old, new = chain["albumOriginal"], chain["albumReplacement"]
        require(all(type(old[k]) is int and old[k] > 0 for k in
                    ("device", "inode", "ctimeNs", "cloneID", "links", "private", "allocated"))
                and old["private"] == old["allocated"] and old["links"] == 1, "album was not fully private")
        require(all(type(new[k]) is int for k in ("device", "inode", "displacedID", "keeperID", "cloneID", "links")),
                "invalid album replacement identity")
        require(old["device"] == new["device"] == device and old["sha256"] == new["sha256"] == keeper["sha256"]
                and new["path"] == old["path"] and new["displacedID"] == old["inode"]
                and new["keeperID"] == keeper["inode"] and new["cloneID"] == keeper["cloneID"]
                and type(new["private"]) is int and new["private"] == 0 and new["links"] == 1
                and new["independentlyReopened"] is True, "album failed canonical readback")
        parent = chain["exportParent"]
        require(type(parent["device"]) is int and type(parent["inode"]) is int
                and (parent["path"], parent["device"], parent["inode"]) == (new["path"], device, new["inode"]),
                "export used a different album generation")
        for group in (old["cloneID"], pair["originals"][0]["cloneID"]):
            require((device, group) not in old_groups, "old allocation was credited twice")
            old_groups.add((device, group))
        for stage, prior, current, amount in zip(STAGES, (old, *pair["originals"]),
                                                  (new, *pair["replacements"]), (old["private"], *pair["releasedBytes"])):
            path = prior["path"]
            require(isinstance(path, str) and path and str(Path(path)) == path and not Path(path).is_absolute()
                    and ".." not in Path(path).parts and path != ".", "invalid relative photo path")
            key = (device, path)
            require(key not in members, "original path appears twice")
            proof = chain["readbacks"][stage]
            members[key] = (stage, prior["inode"], current["inode"], prior["sha256"], amount,
                            proof["releaseSHA256"], proof["independentSHA256"])
            for file_id in (prior["inode"], current["inode"]):
                require(type(file_id) is int and file_id > 0 and (device, file_id) not in file_ids,
                        "original or replacement file ID appears twice")
                file_ids.add((device, file_id))
    require(file_ids.isdisjoint(keepers) and old_groups.isdisjoint((d, value[0]) for (d, _), value in keepers.items()),
            "an old allocation or file identity belongs to a keeper")
    seen = set()
    independent = set()
    for batch in batches:
        identifier = batch["releaseSHA256"]
        audit = batch["independentSHA256"]
        require(is_digest(identifier) and identifier not in seen and is_digest(audit) and audit not in independent,
                "missing or repeated batch evidence")
        seen.add(identifier)
        independent.add(audit)
        rows = batch["files"]
        require(bool(rows) and batch["stage"] in STAGES, "empty or unknown release stage")
        amounts = []
        for row in rows:
            key = (row["device"], row["path"])
            amount = row["privateBytes"]
            evidence = (batch["stage"], row["oldInode"], row["newInode"], row["sha256"], amount, identifier, audit)
            require(all(type(row[k]) is int for k in ("device", "oldInode", "newInode", "privateBytes"))
                    and members.pop(key, None) == evidence,
                    "file attribution differs from its original and independent readback")
            amounts.append(amount)
        require(type(batch["releasedBytes"]) is int and batch["releasedBytes"] == sum(amounts),
                "batch total differs from the per-file releases")
        space[batch["stage"]] += sum(amounts)
    require(not members, "some path releases are missing")
    return space


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipt", type=Path)
    args = parser.parse_args()
    try:
        packet = json.loads(args.receipt.read_bytes(), object_pairs_hook=unique_keys)
        print(json.dumps(chain_bytes(packet["chains"], packet["batches"]), indent=2))
    except (AttributeError, KeyError, OSError, TypeError, ValueError) as error:
        print(f"Album chain check failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
