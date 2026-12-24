"""RFC 0024 v2. Offline specification examples only, never a production readiness signal."""
import json
from itertools import permutations
from math import ceil
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]


def makespan(work, seconds, split):
    """Two fixed lanes, identical durations within each lane and no borrowing."""
    return max(ceil(n / slots) * duration for n, duration, slots in zip(work, seconds, split))


def lend(work, seconds, split, caps):
    """Lend idle slots immediately. A running request always keeps its slot."""
    remaining, active = list(work), [[], []]
    now = 0
    while True:
        for i in range(2):
            active[i] = [end for end in active[i] if end > now]
        for limits in (split, caps):
            for i in range(2):
                free = sum(split) - sum(map(len, active))
                new = min(remaining[i], free, max(0, limits[i] - len(active[i])))
                remaining[i] -= new
                active[i].extend([now + seconds[i]] * new)
        if not any(active):
            if any(remaining):
                raise ValueError("no capacity")
            return now
        now = min(active[0] + active[1])


def candidate_rates(rates, remaining, shared):
    """An oracle for known steady rates. Unmeasured allocations are ineligible."""
    options = []
    for l, left_rate in rates[0].items():
        for m, right_rate in rates[1].items():
            if l + m <= shared and min(left_rate, right_rate) > 0:
                options.append((max(remaining[0] / left_rate, remaining[1] / right_rate), l, m))
    return min(options, default=None)


def import_actions(inventory, groups):
    """Take already classified evidence as input. Reject overlap, gaps and ambiguous authority."""
    ids = [photo for group, _ in groups for photo in group]
    if (len(set(inventory)) != len(inventory) or set(inventory) != set(ids)
            or len(ids) != len(set(ids)) or any(not 1 <= len(g) <= 10 for g, _ in groups)):
        raise ValueError("unproven partition")
    return [dict(complete=(), luna=("meta",), meta=("luna",), unsent=("luna", "meta"),
                 incompatible="quote", unknown="hold").get(state, "hold")
            for _, state in groups]


def join_trace(groups, events):
    """Only verified, bound receipt IDs enter. Replays are idempotent."""
    verified, joint = {}, set()
    for group, role, receipt in events:
        if group not in groups or role not in ("luna", "meta") or not receipt:
            raise ValueError("unbound event")
        if verified.setdefault((group, role), receipt) != receipt:
            raise ValueError("conflicting receipt")
        if all((group, r) in verified for r in ("luna", "meta")):
            joint.add(group)
    return [sum(r == name for _, r in verified) for name in ("luna", "meta")], joint


class PairScheduleStudy(unittest.TestCase):
    def test_partial_adoption_preserves_prior_tails_and_quotes_earlier_effort(self):
        groups = [((1, 3), "luna"), ((4, 2), "unsent"), ((5,), "incompatible"),
                  ((6,), "unknown"), ((7,), "complete"), ((8,), "meta")]
        self.assertEqual(import_actions(range(1, 9), groups),
                         [("meta",), ("luna", "meta"), "quote", "hold", (), ("luna",)])
        self.assertEqual(import_actions([1], [((1,), "no receipt")]), ["hold"])

    def test_count_alone_cannot_prove_coverage(self):
        for ids in [(1,), (1, 1), (1, 3), (2, 1, 2)]:
            with self.assertRaises(ValueError):
                import_actions([1, 2], [(ids, "luna")])

    def test_fast_reader_can_finish_before_its_peer_in_either_direction(self):
        groups = set(range(12))
        for fast, slow in permutations(("luna", "meta")):
            first = [(i, fast, fast + str(i)) for i in range(12)]
            second = [(i, slow, slow + str(i)) for i in range(12)]
            counts, joined = join_trace(groups, first + second[:1])
            self.assertEqual((sorted(counts), joined), ([1, 12], {0}))
            self.assertEqual(join_trace(groups, first + second + first), ([12, 12], groups))
            with self.assertRaises(ValueError):
                join_trace(groups, first + [(0, fast, "another")])

    def test_lending_beats_both_fixed_splits_in_the_example(self):
        work, seconds = (10000, 17000), (120, 30)
        fixed = makespan(work, seconds, (32, 32))
        best = min(makespan(work, seconds, (n, 64-n)) for n in range(1, 64))
        borrowed = lend(work, seconds, (32, 32), (64, 64))
        self.assertEqual((fixed, best, borrowed), (37560, 26850, 26760))
        self.assertEqual(makespan(work, seconds, (45, 19)), best)
        self.assertEqual(lend(work, seconds, (32, 32), (32, 32)), fixed)
        self.assertEqual(lend(work[::-1], seconds[::-1], (32, 32), (64, 64)), borrowed)

    def test_use_measured_saturation_and_do_not_extrapolate_missing_rates(self):
        luna, meta = {1: .25, 2: .5, 3: .75, 4: 1}, {1: 1, 2: 2, 3: 3, 4: 4}
        self.assertEqual(candidate_rates((luna, meta), (12, 12), 5), (12, 4, 1))
        self.assertEqual(candidate_rates(({1: .25, 2: .3, 3: .2}, meta), (12, 12), 5)[1], 2)
        self.assertIsNone(candidate_rates(({}, meta), (12, 12), 5))

    def test_one_group_at_a_time_cap_still_allows_reserved_counterpart(self):
        # Each group reserves 10 + 4 synthetic cost units and two calls per reader.
        # An outstanding intent remains a liability even after a process restart.
        cost = {"luna": 5, "meta": 2}
        for order in permutations(cost):
            spent = calls = 0
            for _ in range(2):
                self.assertLessEqual((spent + 14), 21)
                self.assertLessEqual(calls + 4, 6)
                reservations = {role: 2 * rate for role, rate in cost.items()}
                for i, role in enumerate(order):
                    headroom = 21 - spent - sum(reservations.values())
                    self.assertLess(headroom, 14)  # no new group can fit
                    self.assertGreaterEqual(reservations[role], cost[role])
                    spent += cost[role]
                    calls += 1
                    reservations.pop(role)
                    if i == 0:
                        self.assertEqual(set(reservations), {order[1]})
                self.assertFalse(reservations)
            self.assertEqual((spent, calls), (14, 4))

    def test_only_fully_bound_evidence_can_offer_go(self):
        # Decision table for the local readiness check, no external authority.
        def state(covered, owner, budget, pilot_allowed, live, blind, approved, same_plan):
            if not all((covered, owner, budget, same_plan)):
                return "HOLD"
            if live and blind and approved:
                return "READY"
            return "PILOT_ONLY" if pilot_allowed and not live else "HOLD"

        self.assertEqual(state(True, True, True, True, False, False, False, True), "PILOT_ONLY")
        self.assertEqual(state(True, True, True, False, True, True, True, True), "READY")
        for index in (0, 1, 2, 4, 5, 6, 7):
            evidence = [True] * 8
            evidence[3] = evidence[index] = False
            self.assertEqual(state(*evidence), "HOLD")

    def test_spec_evidence_and_launch_boundaries_remain_linked(self):
        wiki = (ROOT / "wiki/pair-scheduling.md").read_text()
        spec = (ROOT / "docs/specs/luna-meta-v2.md").read_text()
        for t in (37560, 26850, 26760):
            self.assertIn(f"{t//3600}h {t//60%60:02d}m {t%60:02d}s", wiki)
        for state in ("HOLD", "PILOT_ONLY", "READY"):
            self.assertIn(f"`{state}`", spec)
        self.assertIn("Installed v2", spec)
        self.assertIn("test_pair_schedule_study.py", spec)

    def test_launch_guide_uses_real_policy_and_links_runtime_evidence(self):
        spec = (ROOT / "docs/specs/luna-meta-v2.md").read_text()
        policy = json.loads(spec.split("```json\n", 1)[1].split("```", 1)[0])
        self.assertEqual(policy["version"], 2)
        self.assertGreaterEqual(policy["pilot"]["requestLimit"], policy["pilot"]["groups"] * 4)
        skill = (ROOT / "skills/verify-luna-meta/SKILL.md").read_text()
        cli = (ROOT / "src/pair/cli.js").read_text()
        for command in ("takeover", "ready", "pilot", "approve", "settle", "release"):
            for page in (spec, skill, cli):
                self.assertIn(f"pair {command}", page)
        graph = json.loads((ROOT / "wiki/graph.json").read_text())
        coverage = {edge["href"].split("/feature/open-weights/")[-1] for edge in graph["edges"]
                    if edge["from"] == "photo-select-pair-scheduling" and edge["layer"] == "evidence"}
        for name in ("Launch", "Ownership", "Legacy", "Allocation", "Queues"):
            self.assertIn(f"tests/pair{name}.test.js", coverage)
        self.assertTrue(all((ROOT / item).is_file() for item in coverage))
