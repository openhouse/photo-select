// RFC 0030. A cache test is an ordinary first reading with its existing
// reservation. The immutable attempt, not a timer or a process, spends a turn.
import { check, digest } from '../core/anthropic.js';
import { reserve } from '../core/pairedPlan.js';
import { PAIR_PROFILE } from '../core/pairWire.js';

const waits = [30000, 120000, 600000];
const maximum = waits.length;
const valid = n => Number.isFinite(n) && n >= 0 && n <= 1;
const ratio = a => a.phase === 'seed' ? a.seedRatio : a.cacheRatio;
const passed = a => a?.event === 'verified' && !!a.rawHash && valid(ratio(a)) && ratio(a) >= 0.95;
export const exposure = () => ({
  version: 1, attempts: maximum, waitsMs: [...waits], threshold: 0.95,
  sendMicros: PAIR_PROFILE.luna.reserveMicros,
  seedAndProbeMicros: 2 * PAIR_PROFILE.luna.reserveMicros,
  withRepairReserveMicros: 4 * PAIR_PROFILE.luna.reserveMicros,
});
export const cacheId = (level, role) => 'cache-window-' + level + '-' + role;
export const firstRead = s => !s || (!s.attempts.length && !s.adopted && !s.held &&
  !s.replacementFor && !s.routineFor && !s.repair && !s.receipt && s.left === 2);

// Meta direct is intentionally cold. A future metered lane would have its
// own instance, journal key, deadlines and allowance.
export function cacheRecovery(ctx, role, now, changed) {
  const {j, level} = ctx;
  const id = cacheId(level, role);
  let state = j.get(id) ?? {version:1, level, role, phase:'normal', used:0, failed:[]};
  const checking = () => ['seed','probe'].includes(state.phase);
  const paused = () => !['normal','resume','done'].includes(state.phase);
  const save = (phase, delta = {}) => {
    state = {...state, until:null, reason:null, ...delta, phase, time:now()};
    j.set(id, state);
    changed();
  };
  function drain(reason, a, group) {
    // Already-issued replies may finish in any order. Only the first miss
    // closes admission. The other attempts still own their individual costs.
    ctx.pauses[role] = 'cache';
    if (state.phase === 'drain') return;
    save('drain', {reason, group, failed:a ? [a.hash] : [],
      key:a?.cache?.key ?? state.key, ratio:a && valid(ratio(a)) ? ratio(a) : state.ratio});
  }
  function hold(reason) {
    ctx.pauses[role] = 'cache';
    if (state.phase !== 'hold' || state.reason !== reason) save('hold', {reason});
  }
  // Called once, after local reply reconciliation and before queue admission.
  // Detect a crash on either side of a transition from the actual intents.
  function restore() {
    const seeds = [], probes = [], misses = [];
    for (const [k,row] of j.rows) {
      if (!k.startsWith(level+'-')) continue;
      const s = row[role];
      for (const [i,a] of (s?.attempts ?? []).entries()) {
        const b = a.cache;
        if (!b) continue;
        check(b.version === 1 && b.level === level && b.role === role &&
          Number.isInteger(b.generation) && b.generation >= 0 && b.generation <= maximum &&
          b.key === digest(s.wire.cacheKey) && a.hash === digest([ctx.id,k,role,s.wire.requestHash,i]),
          'Changed cache attempt binding.');
        if (a.event === 'duplicate') ctx.stop = 'reconcile';
        if (a.rawHash && !valid(ratio(a))) ctx.stop = 'meter';
        if (b.step !== 'ordinary') {
          const target = b.step === 'seed' ? seeds : probes;
          check(i === 0 && !a.repair && b.generation > 0 && a.phase === b.step &&
            ['seed','probe'].includes(b.step) && !target[b.generation], 'Conflicting cache intent.');
          target[b.generation] = a;
        }
        if (valid(ratio(a)) && ratio(a) < 0.95) misses.push(a);
      }
    }
    const n = seeds.length ? seeds.length - 1 : 0;
    check(state.role === role && state.level === level && state.version === 1 &&
      state.used <= n && probes.length <= seeds.length, 'Unproven cache allowance.');
    for (let i=1;i<=n;i++) {
      const p = probes[i];
      check(seeds[i] && (!p || (passed(seeds[i]) && p.cache.key === seeds[i].cache.key &&
        p.cache.seed === seeds[i].hash)), 'Unverified recovery probe.');
    }
    const miss = misses.find(a => a.cache.generation === n);
    const success = n && passed(probes[n]);
    if (state.used !== n || (checking() && state.phase === 'probe' && success)) {
      state = {...state, used:n, seed:seeds[n].hash, key:seeds[n].cache.key,
        probe:probes[n]?.hash ?? null, phase:'normal'};
      if (success && !miss) save('resume',{ratio:probes[n].cacheRatio});
      else drain('interrupted check', miss ?? probes[n] ?? seeds[n]);
    } else if (!paused() && (miss || (n && !success))) {
      drain('unproven reuse', miss ?? probes[n] ?? seeds[n]);
    } else if (checking()) {
      // No live permit survives restart, even if its seed is on disk.
      drain('interrupted check', probes[n] ?? seeds[n]);
    }
    if (paused()) ctx.pauses[role]='cache';
  }
  function intent(key, s, wire, phase) {
    if (phase === 'cold' && !checking()) return;
    const step = checking() ? state.phase : 'ordinary';
    const time = now();
    const cacheKey = digest(wire.cacheKey);
    if (checking()) {
      check(firstRead(s) && s.reserve === PAIR_PROFILE[role].reserveMicros &&
        wire.reserveMicros === s.reserve && reserve(j.used,ctx.plan.policy.caps,{},false),
        'Cache check requires a fully funded first reading.');
      if (!wire.cacheKey) { hold('missing reusable prefix'); return false; }
      if (phase !== step || (step === 'probe' && (state.key !== cacheKey ||
          time < state.seedAt || time - state.seedAt >= 1800000 || state.seedGroup === key))) {
        drain('expired or changed cache key');
        return false;
      }
    }
    const generation = state.used + Number(step === 'seed');
    check(generation <= maximum,'Cache allowance exhausted.');
    return {version:1,level,role,step,generation,key:cacheKey,at:time,
      ...(step === 'probe' && {seed:state.seed})};
  }
  function sent(a,key) {
    const b=a.cache;
    if (!b || b.step==='ordinary') return;
    const group=Number(key.split('-')[1])+1;
    if (b.step==='seed') save('seed',{used:b.generation,group,seed:a.hash,seedGroup:key,
      seedAt:b.at,key:b.key,probe:null});
    else save('probe',{group,probe:a.hash});
  }
  function result(a,key) {
    const b=a.cache;
    if (!b || b.generation!==state.used || ctx.stop) return;
    const group=Number(key.split('-')[1])+1;
    if (a.rawHash && !valid(ratio(a))) {ctx.stop='meter';return;}
    if (b.step==='ordinary') {
      if (valid(ratio(a)) && ratio(a)<0.95) drain('low reuse',a,group);
      return;
    }
    if (!passed(a)) return drain('failed '+b.step,a,group);
    if (b.step==='seed') save('probe',{ratio:ratio(a),group});
    else save('resume',{ratio:ratio(a),group});
  }
  function tick(active, left, service, reset) {
    if (!paused() || active) return;
    if (!left) {
      if (ctx.pauses[role] === 'cache') delete ctx.pauses[role];
      save('done');
      return;
    }
    if (state.phase==='hold') return;
    if (ctx.manualCache) return hold('manual review');
    if (checking()) return;
    if (state.used>=maximum) return hold('exhausted');
    if (service?.phase==='stopped') return hold('service stopped');
    const due = Math.max(state.phase==='wait' ? state.until : now()+waits[state.used],service?.until ?? 0);
    if (state.phase!=='wait' || state.until!==due) save('wait',{until:due,reason:state.reason});
    if (now()<due) return;
    reset();
    delete ctx.pauses[role];
    save('seed',{seed:null,probe:null,group:null});
  }
  return {
    restore, intent, sent, result, tick, hold, checking, paused,
    deadline: () => state.phase==='wait' ? state.until : Infinity,
    snapshot: left => ({...state, remaining:maximum-state.used,left,
      nextMicros:left && paused() && state.phase!=='hold' ? PAIR_PROFILE[role].reserveMicros : 0}),
  };
}
