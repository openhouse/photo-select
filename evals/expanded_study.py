"""Rebuild the December 23 comparison from reviewed, anonymous group totals."""
import argparse
import csv
import hashlib
import io
import json
from collections import Counter
from decimal import Decimal
from itertools import combinations
from pathlib import Path

import model_study as history

ROOT = history.ROOT / "expanded"
DIGESTS = {
    "pilot-160.csv": "e0a1744f797878b069772ba6aa05f29620cf4047f6953a003ef42c41511a9e1b",
    "groups.csv": "6c603afc011404af104545a3a450b6b45be4e248026554e83dd232b7ad3492eb",
    "overlap.csv": "dc9af92dcd5b02fc71ff4c62a083e61877f2fd57e1f2b8858ef43c30d05a021b",
}
REF = "M-max"
NEW = ("S-low", "S-medium", "O-low", "O-medium", "M-medium")
ARMS = (REF, "K-max", "N", "J-max", "O-xhigh") + NEW
GROUPS = tuple(range(1, 52))
PILOT = GROUPS[:16]
check = history.check


def records(name, root=ROOT):
    text = (root / name).read_text(encoding="utf-8")
    check(hashlib.sha256(text.encode()).hexdigest() == DIGESTS[name], f"Changed study evidence in {name}")
    return list(csv.DictReader(io.StringIO(text)))


def pilot():
    rows = records("pilot-160.csv")
    result = {r["arm"]: r for r in rows}
    check(len(result) == len(rows) == 44, "Expected 44 initial settings")
    # Rebuild the earlier 24-setting comparison from its original decisions.
    old = history.compare(history.archived(), history.MATCHED)
    codes = dict(zip(history.RATES, "MKLJPN"))
    for (model, effort, route, _), score in old.items():
        key = codes[model] + ("" if effort in ("xhigh", "default") else "-" + effort)
        r = result[key]
        check((r["effort"], r["route"], int(r["hits"]), int(r["kept"]), Decimal(r["usd"])) ==
              (effort, route, score["hits"], score["kept"], score["usd"]), f"Historical drift in {key}")
    return result


def load_groups(rows):
    groups = {i: {} for i in GROUPS}
    for row in rows:
        i, k = int(row["group"]), row["arm"]
        check(i in groups and k in ARMS and k not in groups[i], "Duplicate or unknown group and setting")
        ref, hits, kept, missing, unknown, cached = (int(row[x]) for x in
            ("reference", "hits", "kept", "missing", "missing_ref", "cache_read"))
        check(0 <= ref <= 10 and 0 <= unknown <= missing <= 10 and 0 <= hits <= ref - unknown
              and 0 <= kept-hits <= 10-ref-(missing-unknown), "Impossible selection count")
        check(k != REF or (kept == hits == ref and not missing), "Invalid self comparison")
        check(row["usd"] != "", "Missing cost")
        usd = Decimal(row["usd"])
        check(usd.is_finite() and usd > 0 and cached in (0, 1), "Invalid cost or cache flag")
        status = row["status"]
        check(status in {"prior", "ok", "closing", "speaker", "partial"} and
              (status == "prior") == (i in PILOT or k not in NEW) and
              (status == "partial") == bool(missing), "Invalid evidence status")
        groups[i][k] = dict(ref=ref, tp=hits, kept=kept, missing=missing,
                            unknown=unknown, usd=usd, cached=cached, status=status)
    for group in groups.values():
        check(set(group) == set(ARMS), "Missing group or setting")
        check(len({r["ref"] for r in group.values()}) == 1, "Different references")
    return groups


def complete(groups):
    return [i for i, g in groups.items() if all(r["missing"] == 0 for r in g.values())]


def scores(groups, indices, arms=ARMS):
    out = {}
    for arm in arms:
        subset = [groups[i][arm] for i in indices]
        row = {f: sum(r[f] for r in subset) for f in ("ref", "tp", "kept", "missing", "unknown", "usd", "cached")}
        row.update(n=len(indices)*10, extra=row["kept"]-row["tp"], usd40=row["usd"]*4/len(indices),
                   dialogueHolds=sum(r["status"] in ("closing", "speaker") for r in subset))
        out[arm] = row
    return out


def frontier(data, upper=False):
    check(len({(r["n"], r["ref"]) for r in data.values()}) == 1, "Mixed samples")
    # Only the two explicit sensitivity scenarios can contain missing decisions.
    rows = {k: (r["usd"], r["tp"] + (r["unknown"] if upper else 0))
            for k, r in data.items() if k != REF}
    return [k for k, (price, hits) in sorted(rows.items(), key=lambda item: item[1][0])
            if not any(p <= price and h >= hits and (p < price or h > hits) for p, h in rows.values())]


def overlaps(data):
    seen = set()
    for row in records("overlap.csv"):
        a, b = row["first"], row["second"]
        pair = frozenset((a, b))
        check(len(pair) == 2 and REF not in pair and pair not in seen, "Invalid pair")
        seen.add(pair)
        x, y = data[a], data[b]
        hits, extras = int(row["shared_hits"]), int(row["shared_extras"])
        for key, common, n in [("tp", hits, x["ref"]), ("extra", extras, x["n"]-x["ref"])]:
            check(max(0, x[key]+y[key]-n) <= common <= min(x[key], y[key]), "Impossible intersection")
        yield dict(first=a, second=b, shared_hits=hits, first_only=x["tp"]-hits,
                   second_only=y["tp"]-hits, missed_by_both=x["ref"]-x["tp"]-y["tp"]+hits,
                   shared_extras=extras, combined_review=x["kept"]+y["kept"]-hits-extras)
    check(len(seen) == len(list(combinations(ARMS[1:], 2))), "Incomplete overlap data")


def replay():
    initial = pilot()
    groups = load_groups(records("groups.csv"))
    common = complete(groups)
    check(len(common) == 50 and set(PILOT) <= set(common), "Changed intersection")
    matched = scores(groups, common)
    full = scores(groups, GROUPS)
    extension = scores(groups, [i for i in common if i not in PILOT])
    for k, v in scores(groups, PILOT).items():
        p = initial[k]
        check((v["ref"], v["tp"], v["kept"], v["usd"]) ==
              (105, int(p["hits"]), int(p["kept"]), Decimal(p["usd"])), "Pilot drift")
    check(matched[REF]["ref"] == 304 and full[REF]["ref"] == 311, "Reference drift")
    check(sum(r["missing"] for r in full.values()) == full["S-low"]["unknown"] == 1, "Changed bounds")
    additions = scores(groups, GROUPS[16:], NEW)
    paired = ("O-low", "O-medium", "O-xhigh")
    warm = scores(groups, [i for i in common if all(groups[i][k]["cached"] for k in paired)], paired)
    stability = Counter(k for j in common for k in frontier(scores(groups, [i for i in common if i != j])))
    return initial, matched, extension, full, additions, warm, stability


def interval(low, high):
    return low if low == high else f"{low}–{high}"


def sensitivity(initial, full):
    low, high = frontier(full), frontier(full, upper=True)
    for k, z in sorted(full.items(), key=lambda item: item[1]["usd"]):
        t, ref = z["tp"], z["ref"]
        hits = interval(str(t), str(t+z["unknown"]))
        recall = interval(f"{100*t/ref:.1f}", f"{100*(t+z['unknown'])/ref:.1f}")
        kept = interval(str(z["kept"]), str(z["kept"]+z["missing"]))
        fee = z["usd40"]
        cells = [z["n"]-z["missing"], f"{hits} / {ref}", f"<b>{recall}%</b>", kept,
                 f"${fee:.3f}" if fee < 1 else f"${fee:.2f}",
                 "Reference" if k == REF else "Yes" if k in low and k in high
                 else "Possible" if k in low or k in high else "—"]
        name = initial[k]["model"] + " " + initial[k]["effort"]
        yield f'<tr><th scope="row">{name}</th>' + "".join(f"<td>{c}</td>" for c in cells) + "</tr>"


def report(out):
    initial, matched, ext, full, new, warm, stable = replay()
    points = []
    for k, r in initial.items():
        same = dict(n=160, ref=105, tp=int(r["hits"]), kept=int(r["kept"]),
                    usd=Decimal(r["usd"]), dialogueHolds=int(r["dialogue_holds"]))
        p = dict(arm=k, model=r["model"], effort=r["effort"], route=r["route"],
                 flag=bool(same["dialogueHolds"]), same=same)
        if k in matched:
            p.update(matched=matched[k], second=ext[k])
        points.append(p)
    winners = frontier(matched)
    unchanged = winners == frontier(full) == frontier(full, upper=True)
    cost = sum(r["usd"] for r in new.values())
    holds = sum(r["dialogueHolds"] for r in new.values())
    template = (ROOT/"chart.html.in").read_text(encoding="utf-8")
    html = (template.replace("__POINTS__", json.dumps({"points": points}, default=float))
            .replace("__SENSITIVITY__", "\n".join(sensitivity(initial, full)))
            .replace("__COST__", f"{cost:.2f}").replace("__HOLDS__", str(holds))
            .replace("__ROBUST__", "Either decision leaves the frontier unchanged." if unchanged
                     else "See the two scenarios in the sensitivity table."))
    out.mkdir()
    (out/"index.html").write_text(html, encoding="utf-8")
    history.write(out/"overlap.csv", overlaps(matched))
    for name, results in [("matched", matched), ("next-340", ext), ("full-510", full),
                          ("new-requests", new), ("opus-cache-reads", warm)]:
        history.write(out/f"{name}.csv", (dict(arm=k, model=initial[k]["model"], effort=initial[k]["effort"],
                      **r, min_recall=r["tp"]/r["ref"], max_recall=(r["tp"]+r["unknown"])/r["ref"])
                      for k, r in results.items()))
    history.write(out/"frontier.csv", (dict(arm=k, on_frontier=k in winners, in_50_omissions=stable[k])
                                       for k in matched if k != REF))
    print(f"500 matched photos, 304 reference keeps. New estimated base cost ${cost:.2f}.")
    print("Frontier by ascending cost:", ", ".join(winners))


def kit():
    from study_archive import archive
    initial, matched, *_ = replay()
    groups = load_groups(records('groups.csv'))
    columns = (REF, 'K-max', 'N', 'J-max', 'O-xhigh', 'O-medium', 'O-low', 'S-low', 'S-medium', 'M-medium')
    rows = [dict(number=i, arms={k: dict(**r, column=columns.index(k)) for k, r in groups[i].items()})
            for i in complete(groups)]
    return dict(pilot=initial, rows=rows, old=archive(history.ROOT),
                summary=dict(complete=len(matched), reference=matched[REF]["ref"], frontier=len(frontier(matched))))


if __name__ == "__main__":
    import sys
    if sys.argv[1:] == ['--kit']:
        print(json.dumps(kit(), default=float))
        sys.exit(0)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    report(parser.parse_args().out)
