// Only a signed opt-in Level 1 run may defer rendering until dispatch.
import { check, digest } from '../core/anthropic.js';
import { roles } from '../core/pairedPlan.js';
import { buildGroup, verifyLuna } from './plan.js';

function apply(g, row, map) {
  const { index, images, hold, pair } = row;
  check(g?.pending && images.length === g.ids.length &&
    (hold ? !g.proof && g.legacy === 'fresh' && pair === null && hold.group === index + 1 &&
      digest(hold.ids) === digest(g.ids) && hold.errors.length && hold.errors.every(e => g.ids.includes(e.id))
      : pair?.length === 2 && pair.every(h => /^[0-9a-f]{64}$/.test(h))), 'Invalid group checkpoint.');
  for (const [k, id] of g.ids.entries()) {
    const item = map.get(id), image = images[k];
    if (!image) check(hold?.errors.some(e => e.id === id), 'Missing prepared image.');
    else {
      check(/^[0-9a-f]{64}$/.test(image[0]) && Number.isSafeInteger(image[1]) && image[1] > 0 &&
        (!item.preparedHash || (item.preparedHash === image[0] && item.preparedBytes === image[1])),
        'Conflicting prepared image.');
      [item.preparedHash, item.preparedBytes] = image;
    }
  }
  g.hashes = pair;
  if (hold) g.imageHold = hold;
  delete g.pending;
}

export function restoreChecks(p, j) {
  const map = new Map(p.inv.items.map(x => [x.id, x]));
  for (const [key, v] of j.rows) if (key.startsWith('group-check-')) {
    const [row] = v.rows;
    check(v.rows.length === 1 && key === 'group-check-' + row.index, 'Changed group index.');
    apply(p.groups[row.index], row, map);
  }
  for (const [i, g] of p.groups.entries()) {
    const paid = j.get('1-' + i);
    if (!paid) continue;
    check(!g.pending && !g.imageHold && roles.every((r, k) => {
      const s = paid[r];
      return s && (!s.wire || s.wire.requestHash === g.hashes[k]) &&
        (!s.attempts.length || s.wire) && (!s.receipt || s.receipt.requestHash === g.hashes[k]);
    }), 'Unverified historical request.');
  }
}

export async function checkGroup(ctx, g, index) {
  if(g.late) return buildGroup(g,ctx.map,ctx.text,undefined,undefined,ctx.performance?.record,ctx.performance?.hardware);
  const errors = [];
  const isolate = g.pending && !g.proof && g.legacy === 'fresh';
  const wires = await buildGroup(g, ctx.map, ctx.text, ctx.plan.inv, isolate ? errors : undefined,ctx.performance?.record,ctx.performance?.hardware);
  if (!g.pending) return wires;
  const key = 'group-check-' + index;
  check(!ctx.j.get(key) && !ctx.j.get('1-' + index), 'Unexpected prior group activity.');
  if (g.proof) await verifyLuna(g, wires.luna);
  const images = g.ids.map(id => {
    const x = ctx.map.get(id);
    return x.preparedHash ? [x.preparedHash, x.preparedBytes] : null;
  });
  const row = { index, images, pair: wires && roles.map(r => wires[r].requestHash),
    ...(errors.length && { hold: { group: index + 1, ids: g.ids, errors } }) };
  apply(g, row, ctx.map);
  ctx.j.set(key, { rows: [row] });
  return wires;
}

// Limit local rendering independently of the transport window.
export function localPreparations(render = checkGroup, slots = () => 4) {
  let busy = 0;
  const waiting = [];
  return async function prepare(ctx, g, index, urgent = false) {
    if (busy>=slots()) await new Promise(resolve => urgent ? waiting.unshift(resolve) : waiting.push(resolve));
    else busy++;
    try {
      if (ctx.stop || ctx.signal?.aborted) return null;
      return await render(ctx, g, index);
    } finally {
      busy--;
      while(waiting.length && busy<slots()){busy++;waiting.shift()()}
    }
  };
}
