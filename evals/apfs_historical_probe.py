"""Exercise historical date preservation and atomic exchange on disposable macOS files."""
import argparse
import ctypes
import hashlib
import json
import os
from pathlib import Path
import platform
import plistlib
import struct
import subprocess
import sys
import tempfile

from apfs_historical_repair import changed_provenance, preserved_keeper_fork
from apfs_materialization import physical, SIZE

# Darwin sys/attr.h stores timespecs in attribute-bit order, at four-byte alignment.
TIME_BITS = 0x200 | 0x400 | 0x1000 | 0x2000 | 0x10000000  # created, modified, accessed, backup, added
RETURNED = 0x80000000


def checked(code):
    if code:
        err = ctypes.get_errno()
        raise OSError(err, os.strerror(err))


def dates(lib, path, restore=None):
    if restore is not None:
        request = struct.pack("=HH5I", 5, 0, TIME_BITS, 0, 0, 0, 0)
        checked(lib.setattrlist(os.fsencode(path), request, restore, len(restore), 0))
    request = struct.pack("=HH5I", 5, 0, TIME_BITS | RETURNED, 0, 0, 0, 0)
    result = ctypes.create_string_buffer(24 + 5 * 16)
    checked(lib.getattrlist(os.fsencode(path), request, result, len(result), 0))
    length, common = struct.unpack_from("=II", result)
    if length != len(result) or common != TIME_BITS | RETURNED:
        raise ValueError("native date fields unavailable")
    return result.raw[24:]


def attributes(path):
    names = subprocess.check_output(["/usr/bin/xattr", path], text=True).splitlines()
    return {name: hashlib.sha256(bytes.fromhex(subprocess.check_output(
        ["/usr/bin/xattr", "-px", name, path], text=True))).hexdigest() for name in names}

def probe_keeper_fork(lib, root):
    source, original, clone = (root / name for name in ("source-with-fork", "forkless-original", "forkless-clone"))
    data, extra = os.urandom(256 * 1024), os.urandom(16 * 1024)
    source.write_bytes(data)
    original.write_bytes(data)
    fork = source / "..namedfork" / "rsrc"
    fork.write_bytes(extra)

    def observe(file):
        info = file.stat()
        attrs = attributes(file)
        payload = (file / "..namedfork" / "rsrc").read_bytes() if "com.apple.ResourceFork" in attrs else b""
        storage = physical(file)
        return dict(device=info.st_dev, inode=info.st_ino, changeTimeNs=info.st_ctime_ns,
                    cloneID=storage["cloneId"], private=storage["privateBytes"],
                    resourceForkBytes=len(payload), xattrs=attrs)

    keeper = observe(source)
    checked(lib.clonefile(os.fsencode(source), os.fsencode(clone), 0))
    if (clone / "..namedfork" / "rsrc").read_bytes() != extra:
        raise ValueError("disposable clone did not inherit its keeper's fork")
    with original.open("rb") as old, clone.open("r+b") as staged:
        checked(lib.fcopyfile(old.fileno(), staged.fileno(), None, 7))  # ACL, stat and xattrs
        os.fsync(staged.fileno())
    replacement = observe(clone)
    preserved_keeper_fork(keeper, observe(source), observe(original), replacement)
    if fork.read_bytes() != extra or any(p.read_bytes() != data for p in (source, original, clone)):
        raise ValueError("fork or JPEG data changed")
    return {"keeperForkBytes":len(extra), "destinationForkBytes":replacement["resourceForkBytes"],
            "replacementPrivateBytes":replacement["private"]}


def probe(scratch):
    lib = ctypes.CDLL(None, use_errno=True)
    with tempfile.TemporaryDirectory(prefix="historical-photo-probe-", dir=scratch) as directory:
        keeper, archive, parked = (Path(directory) / n for n in ("keeper.jpg", "archive.jpg", "staged.jpg"))
        data = os.urandom(SIZE)
        tag = plistlib.dumps(["Selected\n6"], fmt=plistlib.FMT_BINARY).hex()
        for item in (keeper, archive):
            item.write_bytes(data)
            subprocess.run(["/usr/bin/xattr", "-wx", "com.apple.metadata:_kMDItemUserTags", tag, item], check=True)
        old_dates, old_attrs = dates(lib, archive), attributes(archive)
        original_id, original_allocation = archive.stat().st_ino, physical(archive)
        checked(lib.clonefile(os.fsencode(keeper), os.fsencode(parked), 0))
        if dates(lib, parked, old_dates) != old_dates:
            raise ValueError("staged dates differ")
        checked(lib.renamex_np(os.fsencode(archive), os.fsencode(parked), 2))  # RENAME_SWAP
        if parked.stat().st_ino != original_id or len({p.stat().st_ino for p in (parked, archive, keeper)}) != 3:
            raise ValueError("exchange did not preserve independent identities")
        if any(p.read_bytes() != data for p in (parked, archive, keeper)):
            raise ValueError("JPEG contents differ")
        if dates(lib, archive, old_dates) != old_dates:
            raise ValueError("live archive dates differ")
        provenance_changed = changed_provenance(old_attrs, attributes(archive), allowed=True)
        shared, source = physical(archive), physical(keeper)
        if not original_allocation or original_allocation["privateBytes"] != SIZE or not shared or shared != source or shared["privateBytes"] != 0:
            raise ValueError("private allocation or sharing unverified")
        parked.unlink()
        if physical(archive) != shared:
            raise ValueError("released archive lost sharing")
        with archive.open("r+b") as f:
            f.write(bytes([data[0] ^ 1]))
        edited = physical(archive)
        if keeper.read_bytes() != data or archive.read_bytes() == data or not edited or not 0 < edited["privateBytes"] <= SIZE:
            raise ValueError("independent edit unverified")
        return {"scope": "disposable-synthetic-files", "datesMatched": 5, "finderTagsMatched": True,
                "extraKeeperFork":probe_keeper_fork(lib,Path(directory)),
                "provenanceChanged": provenance_changed, "originalPrivateBytes": original_allocation["privateBytes"],
                "replacementPrivateBytes": shared["privateBytes"], "privateBytesAfterEdit": edited["privateBytes"]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scratch-parent", type=Path, required=True)
    args = parser.parse_args()
    if sys.platform != "darwin":
        parser.error("the physical probe requires macOS and an APFS scratch directory")
    result = probe(args.scratch_parent)
    result["macOS"] = platform.mac_ver()[0]
    sources = ("apfs_historical_probe.py", "apfs_historical_repair.py", "apfs_materialization.py")
    result["sourceSha256"] = {n: hashlib.sha256(Path(__file__).with_name(n).read_bytes()).hexdigest() for n in sources}
    print(json.dumps(result, indent=2))
