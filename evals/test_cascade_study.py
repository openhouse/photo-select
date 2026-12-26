"""Offline checks for RFC 0020. No model calls or production changes."""
import unittest

import cascade_study as c


class CascadeStudy(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rows, cls.overlap = c.selectors()
        cls.routes = list(c.schedules(cls.rows))

    def test_disagreements_are_not_new_votes(self):
        luna, pair = (self.rows[k][:2] for k in (c.LUNA, c.PAIR))
        self.assertEqual((luna, pair), ((310, 252), (344, 268)))
        self.assertEqual(self.overlap, ((248, 232), (261, 243)))
        gains = tuple(y-x for x, y in zip(*self.overlap))
        self.assertEqual(gains, (13, 11))
        self.assertEqual(tuple(x+y for x, y in zip(luna, gains)), (323, 263))
        self.assertEqual(tuple(y-x for x, y in zip(luna, pair)), (34, 16))
        # Sol intersects Luna OR (Meta AND Sol) on exactly Sol AND (Luna OR Meta).
        self.assertEqual(self.rows[c.SOL][:2], (294, 263))
        common = self.overlap[1][1]
        self.assertEqual((luna[1]+gains[1]-common, self.rows[c.SOL][1]-common), (20, 20))

    def test_distinct_routes_and_price(self):
        self.assertEqual(len(set(r[:3] for r in self.routes)), 78**2+78)
        self.assertEqual(len(self.routes), 6162)
        self.assertNotIn(c.ASTRA, [r[0] for r in self.routes])
        self.assertEqual(self.rows[c.PAIR][2], self.rows[c.LUNA][2]+self.rows['E-xhigh'][2])
        self.assertEqual([c.finish(n) for n in (1, 100, 101, 1000)],
                         [c.ASTRA, c.ASTRA, c.SOL, c.SOL])

    def test_resampling_groups_and_coverage(self):
        groups = c.evidence('resampling.csv')
        self.assertEqual([int(r['group']) for r in groups], [i for i in range(1, 52) if i != 27])
        for column, key in [('luna_xhigh_union', c.PAIR), ('luna_high_union', c.HIGH),
                            ('meta_high_kept', 'E-high'), ('luna_flash_union', c.FLASH)]:
            self.assertEqual(sum(int(r[column]) for r in groups), self.rows[key][0])
        for column, key in [('meta_high_usd', 'E-high'), ('meta_xhigh_usd', 'E-xhigh')]:
            self.assertAlmostEqual(sum(float(r[column]) for r in groups)*40/500, self.rows[key][2])

    def test_small_round_stops_on_either_unanimous_result(self):
        # At n=2 only a split triggers a second billed group of one.
        tail = c.terminal(self.rows)
        price = self.rows[c.ASTRA][2]/4
        self.assertAlmostEqual(tail[1][0], price)
        self.assertAlmostEqual(tail[2][0], price*(1+2*.608*.392))
        self.assertAlmostEqual(tail[1][1], 26/28)

    def test_cost_and_survival_scenarios(self):
        staged = {(a,b): scores for a,b,mode,*scores in self.routes if mode=='staged'}
        for first, later, usd, constant, lower in [
                (c.LUNA, c.LUNA, 882, 3.51, 18.13), (c.PAIR, c.LUNA, 1052, 3.63, 19.01),
                (c.LUNA, c.PAIR, 1201, 4.61, 20.37), (c.PAIR, c.PAIR, 1404, 4.70, 21.24)]:
            cost, p, q = staged[first, later]
            self.assertEqual((round(cost), round(100*p, 2), round(100*q, 2)), (usd, constant, lower))
        for scenario in [4, 5]:
            for cap, first in [(1250, c.LUNA), (1500, c.PAIR)]:
                best = max((r for r in self.routes if r[3] <= cap), key=lambda r: r[scenario])
                self.assertEqual(best[:3], (first, c.PAIR, 'staged'))
