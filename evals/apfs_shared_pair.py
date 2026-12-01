"""Check the space released by replacing both members of an older APFS clone pair."""
import argparse
import ctypes
import hashlib
import json
import os
from pathlib import Path
import platform
import struct
import sys
import tempfile

from apfs_materialization import physical, write_new
from apfs_historical_repair import is_digest, require, unique_keys


def paired_bytes(originals, last_original, replacements, keeper, released_bytes):
    """Count the last private allocation after both paths independently reopened."""
    require(len(originals) == len(replacements) == len(released_bytes) == 2, "expected a two-file group")
    first, second = originals
    device, group, amount = first["device"], first["cloneID"], first["allocated"]
    fingerprint = keeper["sha256"]
    require(all(type(n) is int and n > 0 for n in (device, group, amount, keeper["cloneID"])),
            "missing native allocation identity")
    require(is_digest(fingerprint) and keeper["device"] == device and keeper["cloneID"] != group,
            "invalid keeper or same old clone group")
    names = [row["path"] for row in originals]
    ids = [keeper["inode"], *(v["inode"] for v in originals), *(v["inode"] for v in replacements)]
    require(len(set(names)) == 2 and all(isinstance(n, str) and n and not Path(n).is_absolute()
            and ".." not in Path(n).parts for n in names)
            and all(type(i) is int and i > 0 for i in ids) and len(set(ids)) == 5,
            "duplicate path, shared inode, or changed keeper")
    for old in originals:
        require(all(type(old[k]) is int for k in ("device", "cloneID", "private", "allocated", "links")),
                "invalid native pair observation")
        require(old["device"] == device and old["cloneID"] == group and old["sha256"] == fingerprint
                and old["private"] == 0 and old["allocated"] == amount and old["links"] == 1
                and type(old["fullReferences"]) is int and old["fullReferences"] == 2
                and type(old["ctimeNs"]) is int and old["ctimeNs"] > 0, "incomplete older clone pair")
    same = ("path", "device", "inode", "ctimeNs", "cloneID", "allocated", "links", "sha256")
    require(all(last_original[k] == second[k] for k in same)
            and type(last_original["fullReferences"]) is int and last_original["fullReferences"] == 1
            and last_original["private"] == amount, "remaining file has no complete private allocation")
    for old, new in zip(originals, replacements):
        require(all(type(new[k]) is int for k in ("device", "cloneID", "private", "links", "keeperID", "displacedID")),
                "invalid native replacement observation")
        require(new["path"] == old["path"] and new["device"] == device and new["links"] == 1
                and new["displacedID"] == old["inode"] and new["keeperID"] == keeper["inode"]
                and new["sha256"] == fingerprint and new["cloneID"] == keeper["cloneID"]
                and new["private"] == 0 and new["independentlyReopened"] is True, "replacement readback differs")
    require(all(type(n) is int for n in released_bytes) and list(released_bytes) == [0, amount],
            "private data was double counted or estimated")
    return amount


def reference_count(path):
    attrs = struct.pack("=HH5I", 5, 0, 0x80000000, 0, 0, 0, 0x1000)
    out = ctypes.create_string_buffer(64)
    native = ctypes.CDLL(None, use_errno=True)
    if native.getattrlist(os.fsencode(path), attrs, out, len(out), 0x20):
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code))
    length, *returned = struct.unpack_from("=6I", out)
    require(length == 28 and returned[-1] & 0x1000, "full-clone count unavailable")
    return struct.unpack_from("=I", out, 24)[0]


def probe(parent):
    """Run the sequence on fresh synthetic files on the specified APFS volume."""
    require(sys.platform == "darwin", "macOS APFS required")
    native = ctypes.CDLL(None, use_errno=True)

    def clone(src, dst):
        if native.clonefile(os.fsencode(src), os.fsencode(dst), 0):
            number = ctypes.get_errno()
            raise OSError(number, os.strerror(number))

    def observe(path):
        first = path.stat()
        with path.open("rb") as stream:
            fingerprint = hashlib.file_digest(stream, "sha256").hexdigest()
        result = physical(path)
        require(result is not None, "native APFS storage evidence unavailable")
        last = path.stat()
        require((first.st_ino, first.st_ctime_ns) == (last.st_ino, last.st_ctime_ns),
                "synthetic file changed during observation")
        return dict(path=path.name, inode=last.st_ino, device=last.st_dev, ctimeNs=last.st_ctime_ns,
                    allocated=last.st_blocks * 512, links=last.st_nlink, sha256=fingerprint,
                    cloneID=result["cloneId"], private=result["privateBytes"], fullReferences=reference_count(path))

    data = os.urandom(4 * 1024 * 1024)
    with tempfile.TemporaryDirectory(dir=parent, prefix="photo-select-pair-") as name:
        folder = Path(name)
        keeper, first, second = (folder / n for n in ("keeper", "first", "second"))
        write_new(keeper, data)
        write_new(first, data)
        clone(first, second)
        source = observe(keeper)
        originals = [observe(first), observe(second)]
        releases = []
        new = []
        last = None
        for i, path in enumerate((first, second)):
            snapshot = observe(path)
            if i == 1:
                last = snapshot
            releases.append(snapshot["private"])
            stage = folder / "stage"
            clone(keeper, stage)
            os.replace(stage, path)
            current = observe(path)
            current.update(displacedID=originals[i]["inode"], keeperID=source["inode"], independentlyReopened=True)
            new.append(current)
        amount = paired_bytes(originals, last, new, source, releases)
        inputs = ("apfs_shared_pair.py", "apfs_materialization.py", "apfs_historical_repair.py")
        digests = {n: hashlib.sha256(Path(__file__).with_name(n).read_bytes()).hexdigest() for n in inputs}
        return dict(scope="disposable-synthetic-files", files=2, beforeReferences=2,
                    remainingReferences=last["fullReferences"], releasedPerStep=releases, recoveredBytes=amount,
                    macOS=platform.mac_ver()[0], sourceSha256=digests)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--probe-directory", type=Path, help="create a disposable synthetic pair in this directory")
    mode.add_argument("--receipt", type=Path, help="audit a saved pair receipt without changing any files")
    args = parser.parse_args()
    try:
        if args.receipt:
            packet = json.loads(args.receipt.read_bytes(), object_pairs_hook=unique_keys)
            output = {"recoveredBytes": paired_bytes(packet["originals"], packet["lastOriginal"],
                      packet["replacements"], packet["keeper"], packet["releasedBytes"])}
        else:
            output = probe(args.probe_directory)
    except (AttributeError, KeyError, OSError, TypeError, ValueError) as exc:
        print(f"Pair verification held: {exc}", file=sys.stderr)
        return 1
    print(json.dumps(output, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
