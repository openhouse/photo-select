"""RFC 0015 storage controls. Creates disposable synthetic files only."""
import argparse
import ctypes
import errno
import hashlib
import stat
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile


SIZE = 4 * 1024 * 1024
UNSUPPORTED = {errno.ENOTSUP, errno.ENOSYS, errno.EINVAL}


def physical(path):
    # Darwin sys/attr.h and getattrlist(2). Darwin packs returned fields on
    # four-byte boundaries. Read values only when BOTH returned bits are set.
    returned_attrs = 0x80000000
    private_size_and_clone_id = 0x8 | 0x100
    extended_common = 0x20
    request = struct.pack("=HH5I", 5, 0, returned_attrs, 0, 0, 0, private_size_and_clone_id)
    result = ctypes.create_string_buffer(40)
    libc = ctypes.CDLL(None, use_errno=True)
    if not hasattr(libc, "getattrlist"):
        return None
    libc.getattrlist.argtypes = [ctypes.c_char_p, ctypes.c_void_p, ctypes.c_void_p,
                                 ctypes.c_size_t, ctypes.c_ulong]
    if libc.getattrlist(os.fsencode(path), request, result, len(result), extended_common):
        error = ctypes.get_errno()
        if error in UNSUPPORTED or error in (errno.EACCES, errno.EPERM):
            return None
        raise OSError(error, os.strerror(error))
    length, *returned = struct.unpack_from("=6I", result)
    if length != 40 or returned[4] & private_size_and_clone_id != private_size_and_clone_id:
        return None
    private_bytes, clone_id = struct.unpack_from("=qQ", result, 24)
    if private_bytes < 0 or clone_id == 0:
        return None
    return {"cloneId": clone_id, "privateBytes": private_bytes}


def classify(same_volume, same_inode, equal_before, edit_applied, source_unchanged, source, dest):
    if not equal_before or not edit_applied:
        return "content-failure"
    if same_volume and same_inode:
        return "hard-link" if not source_unchanged else "inconsistent"
    if not source_unchanged:
        return "aliased-edit"
    if not same_volume or source is None or dest is None:
        return "unknown"
    if source["cloneId"] == dest["cloneId"] and source["privateBytes"] == dest["privateBytes"] == 0:
        return "shared-clone"
    if source["cloneId"] != dest["cloneId"] and dest["privateBytes"] >= SIZE:
        return "full-copy"
    return "unknown"


def self_test():
    shared = {"cloneId": 41, "privateBytes": 0}
    full = {"cloneId": 42, "privateBytes": SIZE}
    partial = {"cloneId": 41, "privateBytes": 4096}
    # Inputs are independent of what a copy API or application called its work.
    cases = [
        ("shared-clone", True, False, True, True, True, shared, shared),
        ("full-copy", True, False, True, True, True, shared, full),
        ("hard-link", True, True, True, True, False, shared, shared),
        ("inconsistent", True, True, True, True, True, shared, shared),
        ("aliased-edit", True, False, True, True, False, shared, shared),
        ("content-failure", True, False, False, True, True, shared, shared),
        ("content-failure", True, False, True, False, True, shared, shared),
        ("unknown", True, False, True, True, True, None, full),
        ("unknown", True, False, True, True, True, shared, None),
        ("unknown", True, False, True, True, True, shared, partial),
        ("unknown", True, False, True, True, True, shared, {**full, "privateBytes": 0}),
        ("unknown", False, True, True, True, True, shared, shared),
    ]
    for expected, *inputs in cases:
        actual = classify(*inputs)
        if actual != expected:
            raise ValueError(f"expected {expected}, observed {actual}")
    checks = [
        ("shared-clone", {"status": "cloned"}, "pass", "pass"),
        ("shared-clone", "clone", "pass", "pass"),
        ("full-copy", {"status": "cloned"}, "pass", "fail"),
        ("hard-link", "link", "pass", "fail"),
        ("unknown", "clone", "pass", "unknown"),
        ("shared-clone", "clone", "unknown", "unknown"),
        ("shared-clone", {"outcome": "cloned"}, "pass", "pass"),
        ("full-copy", {"outcome": "cloned"}, "pass", "fail"),
        ("shared-clone", {"status": "cloned", "receipt": {"outcome": "copied"}}, "pass", "fail"),
        ("shared-clone", "copy", "pass", "fail"),
        ("shared-clone", {"status": "cloned", "mode": "copy"}, "pass", "fail"),
    ]
    for observation, claim, calibration, expected in checks:
        actual = helper_status({"observed": observation, "helperReport": {"result": claim}}, calibration)
        if actual != expected:
            raise ValueError(f"{observation} reported as {claim}: expected {expected}, observed {actual}")
    print(json.dumps({"selfTestsPassed": len(cases) + len(checks)}))


def write_new(path, data):
    with path.open("xb") as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())


def measure(folder, method, data, module=None):
    folder.mkdir()
    src = folder / "source"
    dest = folder / "selection"
    write_new(src, data)
    reported = {}
    if module:
        script = """
          import { pathToFileURL } from 'node:url';
          const [file, fn, source, target] = process.argv.slice(1);
          const helper = await import(pathToFileURL(file));
          const value = await helper[fn](source, target);
          console.log(JSON.stringify({ result: value, node: process.version, libuv: process.versions.uv }));
        """
        file, function = module
        completed = subprocess.run(["node", "--input-type=module", "-e", script, str(file),
                                    function, str(src), str(dest)], check=True, capture_output=True, text=True)
        reported = {"helperReport": json.loads(completed.stdout)}
    elif method == "clonefile":
        libc = ctypes.CDLL(None, use_errno=True)
        if not hasattr(libc, "clonefile"):
            return {"primitive": method, "observed": "unknown", "errno": errno.ENOSYS}
        libc.clonefile.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int]
        if libc.clonefile(os.fsencode(src), os.fsencode(dest), 0):
            error = ctypes.get_errno()
            if error in UNSUPPORTED:
                return {"primitive": method, "observed": "unknown", "errno": error}
            raise OSError(error, os.strerror(error))
    elif method == "write-bytes":
        write_new(dest, src.read_bytes())
    else:
        try:
            os.link(src, dest)
        except OSError as error:
            if error.errno in UNSUPPORTED or error.errno == errno.EPERM:
                return {"primitive": method, "observed": "unknown", "errno": error.errno}
            raise

    src_stat, dest_stat = src.stat(), dest.stat()
    src_before, dest_before = physical(src), physical(dest)
    same_volume = src_stat.st_dev == dest_stat.st_dev
    same_inode = src_stat.st_ino == dest_stat.st_ino
    equal_before = src.read_bytes() == dest.read_bytes() == data
    edited = bytes([data[0] ^ 255]) + data[1:]
    with dest.open("r+b") as stream:
        stream.write(edited[:1])
        stream.flush()
        os.fsync(stream.fileno())
    applied = dest.read_bytes() == edited
    isolated = src.read_bytes() == data
    observed = classify(same_volume, same_inode, equal_before, applied, isolated, src_before, dest_before)
    return {"primitive": method, "observed": observed, "sameVolume": same_volume,
            "sameInode": same_inode, "equalBefore": equal_before, "editApplied": applied,
            "sourceUnchanged": isolated, "sourceBefore": src_before, "destinationBefore": dest_before,
            "destinationAfterEdit": physical(dest), **reported}


def control_status(rows, expected):
    if any(row["observed"] not in ("unknown", expected[row["primitive"]]) for row in rows):
        return "fail"
    return "unknown" if any(row["observed"] == "unknown" for row in rows) else "pass"


def helper_status(row, calibration):
    if calibration != "pass" or row["observed"] == "unknown":
        return "unknown"
    result = row["helperReport"]["result"]
    if isinstance(result, dict):
        if result.get("mode") not in (None, "clone", "cloned"):
            return "fail"
        receipt = result.get("receipt", result)
        outcome = receipt.get("outcome")
        if outcome is not None and outcome != "cloned":
            return "fail"
        result = result.get("status", outcome)
    return "pass" if row["observed"] == "shared-clone" and result in ("clone", "cloned") else "fail"


def probe(parent, modules):
    if sys.platform != "darwin":
        print(json.dumps({"status": "unknown", "reason": "Darwin attributes required"}))
        return 2
    expected = {"clonefile": "shared-clone", "write-bytes": "full-copy", "link": "hard-link"}
    with tempfile.TemporaryDirectory(dir=parent.resolve(), prefix=".apfs-rfc-") as scratch:
        payload = os.urandom(SIZE)
        root = Path(scratch)
        rows = [measure(root / name, name, payload) for name in expected]
        calibration = control_status(rows, expected)
        helpers = []
        for name, module in modules.items():
            row = measure(root / name, name, payload, module)
            row["status"] = helper_status(row, calibration)
            helpers.append(row)
    results = {calibration, *(row["status"] for row in helpers)}
    status = "fail" if "fail" in results else "unknown" if "unknown" in results else "pass"
    print(json.dumps({"scope": "synthetic-files", "bytesPerSource": SIZE, "status": status,
                      "controls": {"status": calibration, "results": rows}, "helpers": helpers}, indent=2))
    return {"pass": 0, "fail": 1, "unknown": 2}[status]


def inventory(root):
    """One JSON line per photo. Never follow links or create receipts."""
    root = root.resolve(strict=True)
    extensions = {".jpg", ".jpeg", ".heic", ".heif", ".png", ".tif", ".tiff",
                  ".dng", ".arw", ".cr2", ".cr3", ".nef", ".raf", ".webp", ".avif",
                  ".mov", ".mp4", ".m4v"}
    def report_error(error):
        print(json.dumps({"path": os.path.relpath(error.filename, root),
                          "sharing": "unknown", "error": str(error)}))
    for folder, children, names in os.walk(root, onerror=report_error):
        children[:] = sorted(n for n in children if not n.startswith(".")
                             and not Path(folder, n).is_symlink())
        for name in sorted(names):
            file = Path(folder, name)
            if file.suffix.lower() not in extensions or name.startswith("."):
                continue
            rel = file.relative_to(root)
            row = {"path": str(rel), "membership": list(rel.parts[:-1]), "sharing": "unknown"}
            try:
                before = file.lstat()
                if not stat.S_ISREG(before.st_mode):
                    row["reason"] = "non-regular file"
                else:
                    digest = hashlib.sha256()
                    with os.fdopen(os.open(file, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)), "rb") as stream:
                        for block in iter(lambda: stream.read(1024 * 1024), b""):
                            digest.update(block)
                    observed = physical(file) if sys.platform == "darwin" else None
                    after = file.lstat()
                    if (before.st_dev, before.st_ino, before.st_ctime_ns) != (after.st_dev, after.st_ino, after.st_ctime_ns):
                        raise ValueError("file changed while reading")
                    row.update(sha256=digest.hexdigest(), logicalBytes=before.st_size,
                               volume=before.st_dev, inode=before.st_ino, links=before.st_nlink,
                               allocation=observed)
                    if before.st_nlink > 1:
                        row["sharing"] = "hard-linked"
                    elif observed:
                        row["sharing"] = "measured-private-bytes"
            except (ValueError, OSError) as error:
                row["error"] = str(error)
            print(json.dumps(row))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument("--self-test", action="store_true", help="run decision cases on any platform")
    modes.add_argument("--scratch-parent", type=Path, help="existing writable directory on the target volume")
    modes.add_argument("--inventory", type=Path, help="read-only JSONL inventory of a project")
    parser.add_argument("--check-select", action="store_true", help="test this checkout's cloneIfMissing")
    parser.add_argument("--check-filter", type=Path, metavar="CHECKOUT", help="test Photo Filter's cloneFile")
    parser.add_argument("--check-launcher", type=Path, metavar="LAUNCHER", help="check ordinary and --github-all helper dispatch")
    args = parser.parse_args()
    if args.self_test:
        if args.check_select or args.check_filter or args.check_launcher:
            parser.error("checkout checks require --scratch-parent")
        self_test()
    elif args.inventory:
        if args.check_filter or args.check_select or args.check_launcher:
            parser.error("checkout checks require --scratch-parent")
        inventory(args.inventory)
    else:
        modules = {}
        if args.check_launcher:
            for name, flags in (("launcher-ordinary", []), ("launcher-github-all", ["--github-all"])):
                output = subprocess.check_output(["bash", str(args.check_launcher.resolve()), *flags, "--print-checkout"],
                                                 text=True, timeout=15).strip()
                selected = Path(output)
                if not selected.is_absolute() or not (selected / "src/fsx.js").is_file():
                    parser.error("launcher did not return an installed checkout")
                modules[name] = (selected / "src/fsx.js", "cloneIfMissing")
        if args.check_select:
            modules["photo-select"] = (Path(__file__).resolve().parents[1] / "src/fsx.js", "cloneIfMissing")
        if args.check_filter:
            modules["photo-filter"] = (args.check_filter.resolve() / "backend/utils/clone-file.js", "cloneFile")
        sys.exit(probe(args.scratch_parent, modules))
