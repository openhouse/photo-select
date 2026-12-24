"""RFC 0024. Saved evidence and executable examples, independent of production."""
from pathlib import Path
import unittest

import cascade_study as study


def join(ids, receipts):
    """Model a sealed group's votes after provider-specific validation."""
    if not ids or len(set(ids)) != len(ids):
        return None
    roles = {}
    for name, effort, order, votes in receipts:
        if (name, effort) not in (('Luna', 'max'), ('Meta', 'xhigh')) or order != ids:
            return None
        if len(votes) != len(ids) or set(dict(votes)) != set(ids):
            return None
        if any(v not in ('keep', 'aside') for _, v in votes):
            return None
        if roles.setdefault(name, dict(votes)) != dict(votes):
            return None
    if len(roles) != 2:
        return None
    return {i: frozenset(k for k in roles if roles[k][i] == 'keep') for i in ids}


class LunaMetaStudy(unittest.TestCase):
    def test_rfc_matches_saved_decisions_and_metered_prices(self):
        data, _ = study.selectors()
        rfc = (Path(__file__).resolve().parents[1] /
               'docs/rfcs/0024-luna-meta.md').read_text(encoding='utf-8')
        for label, key in [('Luna Max', study.LUNA), ('Meta Xhigh', 'E-xhigh'),
                           ('Either keeps', study.PAIR)]:
            n, hits, price = data[key]
            self.assertIn(f'| {label} | {n} ({n/500:.1%}) | {hits} ({hits/304:.1%}) | '
                          f'${price:.4f} |', rfc)
        for i, (total, expected) in enumerate([(500, (240, 70, 34, 156)),
                                               (304, (206, 46, 16, 36))]):
            a, b, union = (data[k][i] for k in (study.LUNA, 'E-xhigh', study.PAIR))
            self.assertEqual((a+b-union, union-b, union-a, total-union), expected)
        self.assertAlmostEqual(data[study.PAIR][2] / data[study.LUNA][2], 1.3623, places=4)

    ids = ('a', 'b', 'c', 'd')
    luna = ('Luna', 'max', ids, list(zip(ids, ('keep', 'keep', 'aside', 'aside'))))
    meta = ('Meta', 'xhigh', ids, list(zip(ids, ('keep', 'aside', 'keep', 'aside'))))

    def test_short_tail_and_replay_preserve_provenance(self):
        expected = {'a': {'Luna', 'Meta'}, 'b': {'Luna'}, 'c': {'Meta'}, 'd': set()}
        for replies in [[self.luna, self.meta], [self.meta, self.luna, self.meta]]:
            result = join(self.ids, replies)
            self.assertEqual(result, expected)
            self.assertEqual([i for i, kept in result.items() if kept], ['a', 'b', 'c'])

    def test_incomplete_or_conflicting_groups_cannot_seal(self):
        a, b = self.luna, self.meta
        for case in [[a], [b], [a, a], [a, b, (*a[:3], b[3])],
                     [('Luna', 'xhigh', *a[2:]), b], [a, (*b[:2], self.ids[::-1], b[3])]]:
            self.assertIsNone(join(self.ids, case))
        for tail in [[], [('c', 'keep')], [('e', 'aside')], [('d', 'unknown')], b[3]]:
            self.assertIsNone(join(self.ids, [a, (*b[:3], b[3][:-1]+tail)]))

    def test_a_meta_read_of_just_the_asides_cannot_substitute(self):
        smaller = ('Meta', 'xhigh', self.ids[2:], self.meta[3][2:])
        self.assertIsNone(join(self.ids, [self.luna, smaller]))
        ids = ('a', 'a')
        replies = [(role, effort, ids, [('a', 'keep'), ('a', 'aside')])
                   for role, effort in [('Luna', 'max'), ('Meta', 'xhigh')]]
        self.assertIsNone(join(ids, replies))
