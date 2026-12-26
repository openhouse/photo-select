"""Interrupt and resume two exchanges and releases on disposable macOS files."""
import argparse
import ctypes
import hashlib
import json
import os
from pathlib import Path
import platform
import sys
import tempfile

from apfs_historical_probe import checked
from apfs_historical_repair import require
from apfs_materialization import physical


def interrupt_after_one(operation):
    pid = os.fork()
    if not pid:
        try:
            operation()
        except BaseException:
            os._exit(1)
        os._exit(73)
    require(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]) == 73, "fixture interruption failed")


def rehearse(scratch):
    lib = ctypes.CDLL(None, use_errno=True)
    with tempfile.TemporaryDirectory(prefix="photo-continuation-", dir=scratch) as tmp:
        root = Path(tmp)
        archive = root / "_keep" / "_level-002"
        parked = archive / ".staged"
        parked.mkdir(parents=True)
        keeper = root / "keeper.bin"
        payload = os.urandom(1024 * 1024)
        keeper.write_bytes(payload)
        names = ("first.bin", "second.bin")
        recorded = {}
        for name in names:
            live, stage = archive / name, parked / name
            live.write_bytes(payload)
            original = physical(live)
            require(original and original["privateBytes"] == len(payload), "private fixture unavailable")
            checked(lib.clonefile(os.fsencode(keeper), os.fsencode(stage), 0))
            recorded[name] = [live.stat().st_ino, stage.stat().st_ino, original["privateBytes"]]
        journal = root / "journal.json"
        journal.write_text(json.dumps(recorded))

        def exchange(name, record):
            live, stage = archive / name, parked / name
            identities = [live.stat().st_ino, stage.stat().st_ino]
            old, new, _ = record
            if identities == [new, old]:
                return
            require(identities == [old, new], "unexpected pair during exchange")
            checked(lib.renamex_np(os.fsencode(live), os.fsencode(stage), 2))  # RENAME_SWAP

        interrupt_after_one(lambda: exchange(names[0], recorded[names[0]]))
        recorded = json.loads(journal.read_text())
        require([(archive / n).stat().st_ino for n in names] ==
                [recorded[names[0]][1], recorded[names[1]][0]], "partial exchange not observed")
        for name, record in recorded.items():
            exchange(name, record)
        shared = physical(keeper)
        require(shared and shared["privateBytes"] == 0, "native sharing unavailable")
        for name, (old, new, _) in recorded.items():
            live, stage = archive / name, parked / name
            require(live.stat().st_ino == new and stage.stat().st_ino == old and
                    live.read_bytes() == stage.read_bytes() == keeper.read_bytes() == payload and
                    physical(live) == shared, "whole-batch verification failed")
        verified = root / "verified.json"
        verified.write_text(json.dumps(recorded))

        def release(name, record):
            live, stage = archive / name, parked / name
            require(live.stat().st_ino == record[1] and physical(live) == shared and
                    live.read_bytes() == keeper.read_bytes() == payload, "replacement changed")
            if stage.exists():
                require(stage.stat().st_ino == record[0] and stage.read_bytes() == payload,
                        "displaced original changed")
                stage.unlink()

        interrupt_after_one(lambda: release(names[0], recorded[names[0]]))
        released = json.loads(verified.read_text())
        require(sorted(p.name for p in parked.iterdir()) == [names[1]], "partial release not observed")
        remaining = names[1]
        old, new, size = released[remaining]
        try:
            release(remaining, [new, new, size])
        except ValueError:
            require((parked / remaining).stat().st_ino == old, "unexpected original removed")
        else:
            raise ValueError("unexpected original identity accepted for release")
        for _ in range(2):
            for name, record in released.items():
                release(name, record)
        require(not list(parked.iterdir()), "displaced originals remain")
        return {"scope": "disposable native process-interruption rehearsal", "files": len(released),
                "partialExchangeObserved": True, "partialReleaseObserved": True,
                "unexpectedOriginalRetained": True, "repeatReleaseVerified": True,
                "originalPrivateBytes": sum(v[2] for v in released.values()),
                "replacementPrivateBytes": sum(physical(archive / n)["privateBytes"] for n in names)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scratch-parent", required=True, type=Path)
    args = parser.parse_args()
    if sys.platform != "darwin":
        parser.error("requires a macOS APFS scratch directory")
    result = rehearse(args.scratch_parent)
    result["macOS"] = platform.mac_ver()[0]
    result["sourceSha256"] = {n: hashlib.sha256(Path(__file__).with_name(n).read_bytes()).hexdigest()
                              for n in ("apfs_continuation_probe.py", "apfs_historical_probe.py",
                                        "apfs_historical_repair.py", "apfs_materialization.py")}
    print(json.dumps(result, indent=2))
