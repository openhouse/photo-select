"""Verify the producer's filtered source roster against the round that consumes it."""
from pathlib import PurePosixPath
import math
import re


def require(condition, message):
    if not condition:
        raise ValueError(message)


def filename(value):
    require(isinstance(value, str) and bool(value) and value not in (".", "..")
            and PurePosixPath(value).name == value and "\x00" not in value,
            "invalid photo filename")
    return value


def indexed(rows, field):
    result = {}
    for row in rows:
        key = filename(row[field])
        require(key not in result, "duplicate filename")
        result[key] = row
    return result


def mirror_members(snapshot, level, consumer):
    fields = ("id", "directory", "originalDirectory", "level", "terminalLevel", "unfilteredCount")
    require(all(snapshot[k] == consumer[k] for k in fields), "consumer names another source")
    require(all(snapshot[k] == level[k] for k in ("id", "level", "terminalLevel", "unfilteredCount"))
            and level["directory"] == snapshot["originalDirectory"], "different original level")
    dest, source = (PurePosixPath(snapshot[k]) for k in ("directory", "originalDirectory"))
    require(type(snapshot["level"]) is int and snapshot["level"] > 0, "invalid level")
    require(all(p.is_absolute() and ".." not in p.parts for p in (dest, source))
            and dest != source and dest.name == source.name == f"_level-{snapshot['level']:03d}",
            "unexpected original or mirror path")
    require(dest.parent.name == snapshot["id"] and dest.parent.parent.name == "_sources",
            "unrecognized mirror directory")
    rows = indexed(snapshot["files"], "filename")
    expected = indexed(consumer["files"], "filename")
    original_names = [filename(n) for n in snapshot["rawFilenames"]]
    filtered_names = [filename(n) for n in level["filenames"]]
    require(len(set(original_names)) == len(original_names) == snapshot["unfilteredCount"]
            and len(set(filtered_names)) == len(filtered_names)
            and set(rows) == set(filtered_names) == set(expected)
            and rows.keys() <= set(original_names), "different source inventories")
    for name, row in rows.items():
        require(type(row["bytes"]) is int and row["bytes"] > 0
                and isinstance(row["sha256"], str) and re.fullmatch("[a-f0-9]{64}", row["sha256"])
                and (row["bytes"], row["sha256"]) == (expected[name]["bytes"], expected[name]["sha256"]),
                "different source bytes")
        require(all(type(row[k]) is int and row[k] > 0 for k in ("originalIno", "originalDev"))
                and type(row["originalMtimeMs"]) in (float, int) and math.isfinite(row["originalMtimeMs"]),
                "missing original identity")
    return rows


def check_original(row, original, mirror):
    """Both observations come from regular files on the authenticated current mount."""
    require(original.st_dev == mirror.st_dev and original.st_ino == row["originalIno"]
            and mirror.st_ino != original.st_ino, "original file identity differs")
    require(original.st_size == mirror.st_size == row["bytes"], "original or mirror size differs")
    for file in (original, mirror):
        require(abs(file.st_mtime_ns / 1_000_000 - row["originalMtimeMs"]) <= 1,
                "original or mirror modification time differs")
