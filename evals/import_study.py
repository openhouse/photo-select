"""Join authorized local outputs to the verified private inputs. No remote calls."""
import argparse
import hashlib
import json
from pathlib import Path

from model_study import MATCHED, GROUPS, FIELDS, check, load, setting, write


def filenames(path, group):
    # The first two requests used a Batch envelope. Later packets store the body.
    packet = json.loads(path.read_bytes())
    inputs = packet.get("body", packet)["input"]
    wire = json.dumps(inputs, separators=(",", ":"), ensure_ascii=False).encode()
    check(hashlib.sha256(wire).hexdigest() == GROUPS[group]["input_sha256"], group+" changed input")
    blocks = inputs[1]["content"]
    names = [json.loads(block["text"])["filename"] for block in blocks[1::2]]
    check(len(blocks) == 21 and len(set(names)) == 10 and
          all(b["type"] == "input_image" for b in blocks[2::2]), group+" bad image order")
    return names


def encode(names, decisions):
    keyed = {d["filename"]: d["decision"] for d in decisions}
    check(len(decisions) == len(names) and set(keyed) == set(names), "Mismatched filenames")
    check(all(v in ("keep", "aside") for v in keyed.values()), "Invalid decision")
    return "".join("K" if keyed[n] == "keep" else "A" for n in names)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("packets", type=Path, help="private JSON map from group IDs to request paths")
    parser.add_argument("--replies", type=Path, help="private normalized results JSON")
    parser.add_argument("--out", type=Path, help="new numeric CSV")
    args = parser.parse_args()
    paths = json.loads(args.packets.read_bytes())
    check(set(paths) == set(MATCHED), "Expected the 16 matched groups")
    names = {g: filenames(args.packets.parent / paths[g], g) for g in MATCHED}
    check(len(set().union(*names.values())) == 160, "Repeated image")
    print("Verified 16 input digests and 160 distinct filenames.")
    check(bool(args.replies) == bool(args.out), "Supply both --replies and --out")
    if not args.replies:
        return
    data = json.loads(args.replies.read_bytes())
    key = setting([data[k] for k in FIELDS[:4]])
    records = []
    for result in data["results"]:
        g = result["group"]
        check(g in names and GROUPS[g]["input_sha256"] == result["input_sha256"],
              "Receipt and input differ")
        bits = encode(names[g], result["decisions"]) if result["status"] == "ok" else ""
        check(bits or not result.get("decisions"), "Incomplete answers cannot be scored")
        records.append(dict(zip(FIELDS, (*key, g, result["input_sha256"], bits,
                                         *(result.get(k, "") for k in FIELDS[7:])))))
    check(records, "Empty import")
    # Validate before publishing any row. Never copy free-text fields from provider replies.
    from tempfile import TemporaryDirectory
    with TemporaryDirectory() as tmp:
        test = Path(tmp) / "candidate.csv"
        write(test, records)
        load([test])
    write(args.out, records)


if __name__ == "__main__":
    main()
