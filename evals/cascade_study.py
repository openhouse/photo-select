"""RFC 0020 aggregate replay. Rates describe frozen votes. Later rounds are hypotheses."""
import argparse
import csv
import hashlib
import io
import itertools
import math
import sys

import expanded_study as study

LUNA, SOL, ASTRA = 'J-max', 'K-max', 'M-max'
PAIR, HIGH, FLASH = 'J-max|E-xhigh', 'J-max|E-high', 'J-max|N'
WORKLOAD = 171547
DIGESTS = {
    'selectors.csv': 'be89bad43f260677a6863c77e1b5804dbf2edd09b4183611f76ec324cf01abed',
    'resampling.csv': 'aecf750b73430f92e7eda97dc21b740047eec3c429daf883b61dc30b4ea4120b',
}


def evidence(name):
    text = (study.ROOT.parent / 'cascade' / name).read_text(encoding='utf-8')
    study.check(hashlib.sha256(text.encode()).hexdigest() == DIGESTS[name], 'Changed cascade input')
    return list(csv.DictReader(io.StringIO(text)))


def selectors():
    groups = study.load_groups(study.records('groups.csv'))
    base = study.scores(groups, study.complete(groups))
    data = {k: (r['kept'], r['tp'], float(r['usd40'])) for k, r in base.items()}
    for row in study.overlaps(base):
        a, b = sorted((row['first'], row['second']))
        hits = data[a][1]+data[b][1]-row['shared_hits']
        data[a+'|'+b] = (row['combined_review'], hits, data[a][2]+data[b][2])
        if {a, b} == {SOL, LUNA}:
            shared = (row['shared_hits']+row['shared_extras'], row['shared_hits'])
    for row in evidence('selectors.csv'):
        k, n, h = row['selector'], int(row['kept']), int(row['hits'])
        if k == '(J-max|E-xhigh)&K-max':
            combined = n, h
            continue
        cost = sum(data[x][2] for x in k.split('|')) if '|' in k else float(row['usd40_single'])
        study.check(k not in data and 0 <= h <= 304 and 0 <= n-h <= 196 and
                    math.isfinite(cost) and cost > 0, 'Invalid selector')
        data[k] = (n, h, cost)
    singles = [k for k in data if '|' not in k and k != ASTRA]
    pairs = {frozenset(k.split('|')) for k in data if '|' in k}
    study.check(len(data) == 79 and pairs == set(map(frozenset, itertools.combinations(singles, 2))),
                'Missing or duplicate pair')
    return data, (shared, combined)


def finish(n):
    return SOL if n > 100 else ASTRA


def binomial(n, p):
    # Start at the mode to avoid losing the tails for large n.
    m = int((n+1)*p)
    weights = [1.]*(n+1)
    odds = p/(1-p)
    for i in range(m, 0, -1):
        weights[i-1] = weights[i]*i/((n-i+1)*odds)
    for i in range(m, n):
        weights[i+1] = weights[i]*(n-i)*odds/(i+1)
    total = sum(weights)
    return [v/total for v in weights]


def terminal(data, control=None):
    # Average over all mixed outcomes. A finalist must itself advance.
    table = [(0., 0., 0.)]
    for n in range(1, 121 if control else 1001):
        key = control or finish(n)
        kept, hits, price = data[key]
        p = kept/500
        q = 26/28 if key == ASTRA else hits/304
        cost = math.ceil(n/10)*price/4
        cost += sum(w*row[0] for w, row in zip(binomial(n, p), table))
        others = binomial(n-1, p)
        def survive(i):
            return others[-1]+sum(w*row[i] for w, row in zip(others, table[1:]))
        table.append((cost, q*survive(1), (1+q)/2*survive(2)))
    return table


def schedules(data):
    keys = sorted(set(data)-{ASTRA})
    tail = terminal(data)
    for first, repeat in itertools.chain(itertools.product(keys, repeat=2), ((k, None) for k in keys)):
        fee, full, lower, n = 0., 1., 1., WORKLOAD
        while n > (1000 if repeat else 120):
            kept, hits, price = data[first if n == WORKLOAD else repeat or first]
            fee += math.ceil(n/10)*price/4
            q = hits/304
            full *= q
            lower *= q if n == WORKLOAD else (1+q)/2
            n = math.floor(n*(kept/500)+.5)
        usd, a, b = (tail if repeat else terminal(data, first))[n]
        yield (first, repeat or first, 'staged' if repeat else 'constant', fee+usd, full*a, lower*b)


def sensitivity(data):
    """Optional NumPy replay in the original order so that the seeded draws match."""
    import numpy as np
    groups = study.load_groups(study.records('groups.csv'))
    samples = {k: [] for k in [LUNA, SOL, ASTRA, 'E-high', HIGH, PAIR, FLASH]}
    for i, r in zip(study.complete(groups), evidence('resampling.csv')):
        study.check(i == int(r['group']), 'Mismatched groups')
        for k in [LUNA, SOL, ASTRA]:
            samples[k].append((groups[i][k]['kept'], float(groups[i][k]['usd'])))
        samples['E-high'].append((int(r['meta_high_kept']), float(r['meta_high_usd'])))
        for k, field, usd in [(HIGH, 'luna_high_union', r['meta_high_usd']),
                              (PAIR, 'luna_xhigh_union', r['meta_xhigh_usd']),
                              (FLASH, 'luna_flash_union', groups[i]['N']['usd'])]:
            samples[k].append((int(r[field]), samples[LUNA][-1][1]+float(usd)))
    rng = np.random.default_rng(22026)
    draws = np.hstack((rng.integers(0, 16, (10000, 16)), rng.integers(16, 50, (10000, 34))))
    rates = {}
    for k, rows in samples.items():
        counts, prices = np.array(rows).T
        study.check(len(rows) == 50 and counts.sum() == data[k][0] and
                    math.isclose(prices.mean()*4, data[k][2]), 'Resampling totals changed')
        rates[k] = counts[draws].sum(axis=1)/500, prices[draws].sum(axis=1)/50
    routes = [(k, k) for k in ('E-high', LUNA, HIGH, PAIR, FLASH)]
    routes += [(PAIR, LUNA), (FLASH, LUNA), (LUNA, None), (PAIR, None), (FLASH, None),
               (LUNA, PAIR), (HIGH, LUNA)]
    for first, repeat in routes:
        n, cost = np.full(10000, WORKLOAD), np.zeros(10000)
        for step in range(200):
            if not n.any():
                break
            r, price = rates[first if not step else repeat or first]
            if repeat:
                for threshold, k in [(1000, SOL), (100, ASTRA)]:
                    r = np.where(n <= threshold, rates[k][0], r)
                    price = np.where(n <= threshold, rates[k][1], price)
            cost += np.ceil(n/10)*price
            kept = rng.binomial(n, r)
            n = np.where(kept == n, 0, kept)
        study.check(not n.any(), 'Simulation incomplete')
        yield first, repeat or 'constant', *np.rint(np.percentile(cost, [10, 50, 90])).astype(int), int((cost > 1500).sum())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--resample', action='store_true')
    args = parser.parse_args()
    settings, _ = selectors()
    writer = csv.writer(sys.stdout, lineterminator='\n')
    if args.resample:
        writer.writerow(['first', 'repeat', 'p10_USD', 'median_USD', 'p90_USD', 'over_1500_of_10000'])
        writer.writerows(sensitivity(settings))
    else:
        writer.writerow(['first', 'repeat', 'finish', 'base_USD', 'survival_fraction', 'lower_miss_fraction'])
        writer.writerows(schedules(settings))
