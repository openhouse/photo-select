"""Rebuild Photo Select's matched study offline. No provider imports or network calls."""
import argparse
import csv
import hashlib
import io
import itertools
import re
from collections import defaultdict
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parent / "model-study"
REFERENCE = ("gpt-6.3-astra", "max", "batch", "first")
FIELDS = ("model effort route trial group input_sha256 decisions input_tokens "
          "cache_read cache_write output_tokens base_usd status").split()
RATES = {  # Historical USD per million: ordinary, read, write, output.
    "gpt-6.3-astra": ("8", ".4", "10", "30"),
    "gpt-6.2-sol": ("2", ".1", "2.5", "7.5"),
    "gpt-6.1-terra": ("1", ".05", "1.25", "3.75"),
    "gpt-6-luna": (".1", ".01", ".125", ".375"),
    "mimo-v2.6-pro": (".435", ".0036", "0", ".87"),
    "mimo-v2.6-flash": (".14", ".0028", "0", ".28"),
}


def check(condition, message):
    if not condition:
        raise ValueError(message)


def read(path):
    return path.read_text(encoding="utf-8-sig")


groups_text = read(ROOT / "groups.csv")
check(hashlib.sha256(groups_text.encode()).hexdigest() ==
      "5ee160f47d07bf6016c7d2c50994fe7e89d11d3ee842e21844b52719b750d906", "Changed group manifest")
GROUPS = {r["group"]: r for r in csv.DictReader(io.StringIO(groups_text))}
MATCHED = [g for g in GROUPS if GROUPS[g]["matched"] == "1"]
PILOT = MATCHED[:4]
STAGE = [g for g in GROUPS if g.startswith("S")]


def setting(values):
    check(len(values) == 4 and all(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._/-]{0,100}", x)
                                   for x in values), "Use four plain identifiers")
    return tuple(values)


def load(paths, historical=False):
    data = defaultdict(dict)
    for path in paths:
        rows = csv.DictReader(io.StringIO(read(path)))
        check(rows.fieldnames == FIELDS, "Unexpected columns")
        for line, r in enumerate(rows, 2):
            error = f"{path.name} line {line}"
            check(None not in r and None not in r.values(), error)
            key = setting([r[x] for x in FIELDS[:4]])
            g = r["group"]
            check(g in GROUPS and r["input_sha256"] == GROUPS[g]["input_sha256"], error + " input mismatch")
            check(g not in data[key], error + " duplicate setting/group")
            status = r["status"]
            votes = r["decisions"]
            if status == "ok" or (historical and status == "recovered"):
                check(re.fullmatch("[KA]{10}", votes), error + " invalid decisions")
            else:
                check(status in ("capacity", "invalid", "pending") and not votes, error + " invalid status")
            if status in ("capacity", "pending"):
                check(not any(r[x] for x in FIELDS[7:12]), error + " missing work must have blank usage")
            else:
                check(all(re.fullmatch(r"[0-9]{1,12}", r[x]) for x in FIELDS[7:11]), error + " invalid tokens")
                total, hit, write, out = [int(r[x]) for x in FIELDS[7:11]]
                check(0 < total and hit + write <= total, error + " inconsistent usage")
                check(re.fullmatch(r"[0-9]{1,9}(\.[0-9]{1,14})?", r["base_usd"]), error + " invalid price")
                if historical:
                    counts = (total - hit - write, hit, write, out)
                    cost = sum(n * Decimal(v) for n, v in zip(counts, RATES[key[0]])) / 1_000_000
                    check(cost == Decimal(r["base_usd"]), error + " historical charge mismatch")
            data[key][g] = r
    return dict(data)


def frames(g):
    return [g[0] + ":" + i for i in GROUPS[g]["frames"].split()]


def keep(rowset, groups):
    return {i for g in groups for i, d in zip(frames(g), rowset[g]["decisions"]) if d == "K"}


def valid(rowset, groups):
    return [g for g in groups if rowset.get(g, {}).get("decisions")]


def spend(rowset, groups):
    return sum((Decimal(rowset[g]["base_usd"]) for g in groups), Decimal(0))


def score(a, c, n):
    hits = len(a & c)
    return dict(n=n, reference=len(a), hits=hits, kept=len(c), misses=len(a-c), extras=len(c-a),
                recall=hits/len(a) if a else None, precision=hits/len(c) if c else None,
                agreement=1-len(a ^ c)/n)


def compare(data, groups):
    """Include only settings with every requested decision. Keep the reference out of ranking."""
    ref = keep(data[REFERENCE], groups)
    rows = {}
    for key, rs in data.items():
        if valid(rs, groups) != groups:
            continue
        cost = spend(rs, groups)
        rows[key] = dict(**score(ref, keep(rs, groups), 10 * len(groups)),
                         usd=cost, usd40=cost*4/len(groups),
                         read_tokens=sum(int(rs[g]["cache_read"]) for g in groups),
                         write_tokens=sum(int(rs[g]["cache_write"]) for g in groups))
    for key, row in rows.items():
        row["frontier"] = key != REFERENCE and not any(
            k != REFERENCE and v["usd"] <= row["usd"] and v["hits"] >= row["hits"]
            and (v["usd"] < row["usd"] or v["hits"] > row["hits"]) for k, v in rows.items())
    return rows


def pairs(data, groups, candidates):
    keys = list(candidates)
    selected = {k: keep(data[k], groups) for k in keys}
    for k, j in itertools.combinations(keys, 2):
        left, right, ref = selected[k], selected[j], selected[REFERENCE]
        union = score(ref, left | right, len(groups)*10)
        yield dict(left=" ".join(k), right=" ".join(j), pair_agreement=1-len(left ^ right)/union["n"],
                   left_only_hits=len((left-right) & ref), right_only_hits=len((right-left) & ref),
                   union_usd=candidates[k]["usd"]+candidates[j]["usd"], **union)


def archived():
    data = load([ROOT / f"{f}.csv" for f in ("pilot", "stage", "extension")], historical=True)
    rows = compare(data, MATCHED)
    check(len(rows) == 24 and rows[REFERENCE]["kept"] == 105, "Incomplete historical comparison")
    for v in csv.DictReader(io.StringIO(read(ROOT / "baseline.csv"))):
        row = rows[(v["model"], v["effort"], v["route"], "first")]
        check(all(row[f] == int(v[f]) for f in ("hits", "kept", "frontier")) and
              abs(row["usd"] - Decimal(v["usd160"])) <= Decimal("0.000000005"), "Baseline drift")
    return data


def write(path, rows):
    with path.open("x", encoding="utf-8", newline="") as f:
        it = iter(rows)
        first = next(it)
        writer = csv.DictWriter(f, fieldnames=list(first), lineterminator="\n")
        writer.writeheader()
        writer.writerow(first)
        writer.writerows(it)


def template(path, key):
    write(path, (dict(zip(FIELDS, (*key, g, GROUPS[g]["input_sha256"], "", "", "", "", "", "", "pending")))
                 for g in MATCHED))


def secondary(data, out):
    """Keep paired samples separate from the matched comparison."""
    left = data[("gpt-6.2-sol", "high", "batch", "first")]
    right = data[("gpt-6-luna", "medium", "flex", "first")]
    common = valid(right, valid(left, STAGE))
    ref = keep(data[REFERENCE], common)
    union = keep(left, common) | keep(right, common)
    full = keep(data[REFERENCE], STAGE)
    certain = keep(left, valid(left, STAGE)) | keep(right, valid(right, STAGE))
    unknown = {i for g in STAGE if g not in common for i in frames(g)} - certain
    results = []
    for title, scope in (("pilot20", PILOT[:2]), ("stage", STAGE), ("primary", common)):
        for k, rs in data.items():
            subset = valid(rs, scope)
            if subset:
                metrics = score(keep(data[REFERENCE], subset), keep(rs, subset), 10*len(subset))
                results.append(dict(scope=title, setting=" ".join(k), groups=" ".join(subset),
                                    usd=spend(rs, subset), **metrics))
    results.append(dict(scope="primary", setting="Sol high OR Luna medium", groups=" ".join(common),
                        usd=spend(left, common)+spend(right, common), **score(ref, union, len(common)*10)))
    write(out / "subsets.csv", results)
    (out / "bounds.txt").write_text(
        f"Stage I Sol high OR Luna medium, observed complete groups: {len(union & ref)}/{len(ref)}.\n"
        f"Across all 200 frames: {len(full & certain)} to {len(full & (certain | unknown))} "
        f"of {len(full)}. Missing decisions can change this result.\n", encoding="utf-8")


def report(data, out):
    from model_study_report import render
    matched = compare(data, MATCHED)
    # A new or partial setting never changes the denominators of the fixed comparison.
    out.mkdir(parents=True, exist_ok=False)
    for name, groups in [("matched", MATCHED), ("pilot", PILOT), ("later", MATCHED[4:])]:
        results = compare(data, groups)
        write(out / (name + ".csv"), (dict(zip(FIELDS[:4], key), **row) for key, row in results.items()))
    write(out / "pairs.csv", pairs(data, MATCHED, matched))
    write(out / "decisions.csv", (dict(group=g, frame=i, **{
        " ".join(k): (rs[g]["decisions"][ix] if g in valid(rs, [g]) else "") for k, rs in data.items()})
        for g in MATCHED for ix, i in enumerate(frames(g))))
    write(out / "coverage.csv", (dict(zip(FIELDS[:4], k), matched_groups=len(valid(rs, MATCHED)),
        missing=" ".join(g for g in MATCHED if g not in valid(rs, MATCHED)),
        billed_all_groups=sum(Decimal(v["base_usd"] or 0) for v in rs.values()),
        recovered=sum(v["status"]=="recovered" for v in rs.values()),
        invalid=sum(v["status"]=="invalid" for v in rs.values())) for k, rs in data.items()))
    secondary(data, out)
    render(out, matched, REFERENCE)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--add", action="append", type=Path, default=[], help="additional normalized CSV")
    p.add_argument("--out", type=Path, help="new report directory")
    p.add_argument("--template", type=Path, help="new blank CSV")
    p.add_argument("--setting", nargs=4, metavar=("MODEL", "EFFORT", "ROUTE", "TRIAL"))
    args = p.parse_args()
    data = archived()
    extra = load(args.add)
    check(not args.add or extra, "No extra settings")
    check(not (data.keys() & extra.keys()), "Use a new trial ID. Historical settings are immutable.")
    data.update(extra)
    check(bool(args.setting) == bool(args.template), "Give both --setting and --template")
    if args.template:
        key = setting(args.setting)
        check(key not in data, "Existing setting")
        template(args.template, key)
    if args.out:
        report(data, args.out)
    rows = compare(data, MATCHED)
    print(f"{len(rows)} complete settings on 160 photographs. Reference keeps 105.")
    for k, v in sorted(rows.items(), key=lambda kv: kv[1]["usd"]):
        if v["frontier"]:
            print(" ".join(k), f'{v["hits"]}/105', f'USD {v["usd40"]:.6f} per 40')
    for k, rs in extra.items():
        print(" ".join(k), f"{len(valid(rs, MATCHED))}/16 groups complete")


if __name__ == "__main__":
    main()
