"""Check a separately read backup of the old and new Mac provenance records."""
import hashlib
import json
import re

from apfs_historical_repair import is_digest, require, unique_keys


def verify_provenance_backup(raw, archive_digest, decision_bytes, decision_digest, *, source, recovery, records):
    """Compare the separately read backup and decision with an independently observed exchange."""
    require(isinstance(raw, bytes) and hashlib.sha256(raw).hexdigest() == archive_digest,
            "provenance backup content differs")
    require(isinstance(decision_bytes, bytes) and decision_bytes and
            hashlib.sha256(decision_bytes).hexdigest() == decision_digest, "provenance backup decision differs")
    for device in (source, recovery):
        require(isinstance(device, dict) and isinstance(device.get("volumeUUID"), str) and device["volumeUUID"],
                "unidentified provenance volume")
        disks = device.get("physicalDisks")
        require(isinstance(disks, list) and disks and all(
            isinstance(d, str) and re.fullmatch(r"disk[0-9]+", d) for d in disks),
            "unidentified physical disk for provenance")
    require(source["volumeUUID"] != recovery["volumeUUID"] and
            set(source["physicalDisks"]).isdisjoint(recovery["physicalDisks"]),
            "provenance recovery shares the source disk")
    content = json.loads(raw, object_pairs_hook=unique_keys)
    require(isinstance(content, dict) and content.get("volume") == source["volumeUUID"],
            "provenance backup names another source volume")
    require(isinstance(records, list) and records and content.get("records") == records,
            "provenance backup differs from the observed exchanges")
    names, old_ids, new_ids = set(), set(), set()
    for row in records:
        require(isinstance(row, dict) and all(isinstance(row.get(k), str) and row[k]
                for k in ("directory", "name", "asset")) and is_digest(row.get("sha256")) and
                row.get("decisionSha256") == decision_digest, "unbound photo in provenance backup")
        require(all(type(row.get(k)) is int and row[k] > 0 for k in ("oldID", "newID"))
                and type(row.get("oldCtime")) is int and all(isinstance(row.get(k), str)
                and re.fullmatch(r"(?:[0-9a-f]{2})+", row[k]) for k in ("oldHex", "newHex"))
                and row["oldHex"] != row["newHex"], "incomplete provenance exchange")
        names.add((row["directory"], row["name"]))
        old_ids.add(row["oldID"])
        new_ids.add(row["newID"])
    require(len(records) == len(names) == len(old_ids) == len(new_ids) and old_ids.isdisjoint(new_ids),
            "repeated photo or file identity in provenance backup")
    return len(records)
