import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { check, digest, units, validatePacket } from '../core/anthropic.js';
import { compareVotes } from '../core/studyScore.js';
import { open, read, seal } from './store.js';
const program = fileURLToPath(new URL('../../evals/expanded_study.py', import.meta.url));
export const edition = path.join(path.dirname(program), 'model-study', 'expanded');
const run = (args) =>
  execFileSync('python3', ['-B', program, ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 5000000,
  });
export function offline(root, c, cmd, o) {
  check(cmd === 'report' && !o.view, 'Public replay includes all views. Private packets are required for review.');
  const dir = path.join(fs.mkdtempSync(path.join(root, 'report-')), 'historical');
  run(['--out', dir]);
  return { ...open(root, c.numeric).summary, dir, entry: path.join(dir, 'index.html') };
}
function pinned(file, sha) {
  const data = fs.readFileSync(file);
  check(digest(data) === sha, 'Changed private source.');
  return data.toString();
}
function verified({ root, cohort }) {
  check(read(path.join(root, 'manifest.json')).cohort === cohort, 'Wrong historical cohort.');
  return open(root, cohort);
}
// Historical dialogue exceptions do not relax the live validator.
function claude(source, groups, settings, first) {
  const db = JSON.parse(pinned(path.join(source.root, 'ledger.json'), source.ledger));
  const plans = new Map(),
    order = new Map();
  for (const a of Object.values(db.attempts)) {
    const { model, effort } = a.setting;
    const key = model.split('-')[1][0].toUpperCase() + '-' + effort;
    // The completion ledger supersedes both incomplete first-run Max attempts.
    if (first && key === 'H-max') continue;
    if (!plans.has(a.run)) plans.set(a.run, open(source.root, a.run));
    const plan = plans.get(a.run);
    const id = plan.pending.find((t) => t.trial === a.trial)?.group;
    const g = groups.find((g) => g.id === id);
    check(
      g &&
        plan.cohort === source.cohort &&
        plan.wires[a.trial] === a.wire &&
        settings[key] &&
        !settings[key].rows[id],
      'Mismatched pilot trial.',
    );
    const raw = read(path.join(source.root, 'raw-' + a.id + '.json'));
    check(digest(raw.record) === a.checksum && raw.checksum === a.checksum, 'Changed pilot receipt.');
    const response = JSON.parse(raw.record);
    check(response.custom_id === a.id && response.result.message.model === model, 'Pilot reply mismatch.');
    const value = JSON.parse(response.result.message.content.find((b) => b.type === 'text').text);
    if (!order.has(id)) order.set(id, open(source.root, g.packet));
    const { files: names, curators: planCurators } = order.get(id);
    const codes = new Map(value.decisions.map((x) => [x.filename, { keep: 'K', aside: 'A' }[x.decision]]));
    const decisions = names.map((n) => codes.get(n)).join('');
    check(
      codes.size === 10 &&
        value.decisions.length === 10 &&
        /^[KA]{10}$/.test(decisions) &&
        ((a.state === 'ok' && a.decisions === decisions) || (a.state === 'held' && a.stopReason === 'end_turn')),
      'Unverified historical decisions.',
    );
    const u = a.usage;
    // The earlier study accepted this single, specific title omission.
    const titleOnly =
      a.state === 'held' &&
      value.minutes.some((x) => x.speaker === 'Warren Sack') &&
      value.minutes.every(
        (x) =>
          planCurators.includes(x.speaker) ||
          (x.speaker === 'Warren Sack' && planCurators.includes('Prof. Warren Sack')),
      );
    settings[key].rows[id] = {
      status: titleOnly ? 'historical-title' : a.state,
      decisions,
      base_usd: a.charge / units,
      cache_read: u.cache_read_input_tokens,
      input_tokens: u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens,
    };
  }
}
export function expanded(root, map) {
  const { pilot, rows, summary, old } = JSON.parse(run(['--kit']));
  const numeric = seal(root, { summary });
  if (!map)
    return {
      expanded: true,
      numeric,
      replay: false,
      groups: rows.map(({ number }) => ({
        id: 'G' + number,
        frames: Array.from({ length: 10 }, (_, i) => number + ':' + i),
      })),
    };
  const m = read(map);
  const a = verified(m.pilot),
    b = verified(m.expansion);
  verified(m.completion);
  check(
    a.context === b.context && digest(a.base) === digest(b.base) && m.pilot.cohort === m.completion.cohort,
    'Wrong historical context.',
  );
  const sources = [...a.groups, ...b.groups];
  const [header, ...lines] = pinned(m.decisions.path, m.decisions.sha256).trim().split(/\r?\n/);
  check(
    sources.length === 51 &&
      lines.length === 51 &&
      header ===
        'group,Astra Max,Sol Max,MiMo Flash,Luna Max,Opus Xhigh,Opus Medium,Opus Low,Sonnet Low,Sonnet Medium,Astra Medium',
    'Historical layout changed.',
  );
  const settings = {};
  for (const [id, r] of Object.entries(pilot)) {
    const orig = old.settings.find((s) => s.trial === 'first' && s.label === r.model + ' ' + r.effort);
    settings[id] = {
      id,
      label: r.model + ' ' + r.effort,
      model: r.model,
      effort: r.effort,
      route: r.route,
      trial: 'first',
      rows: orig?.rows ?? {},
    };
  }
  claude(m.pilot, a.groups, settings, true);
  claude(m.completion, a.groups, settings, false);
  const files = new Set(),
    images = new Set(),
    groups = [];
  for (const { number, arms } of rows) {
    const g = sources[number - 1],
      src = number <= 16 ? m.pilot : m.expansion;
    const [id, ...values] = lines[number - 1].split(',');
    check(id === g.id && values.length === 10 && g.frames.length === 10, 'Group order changed.');
    if (number <= 16)
      check(
        old.groups[number - 1].input === g.input && digest(old.groups[number - 1].frames) === digest(g.frames),
        'Pilot frame drift.',
      );
    const p = open(src.root, g.packet);
    validatePacket(p);
    check(
      p.files.length === 10 &&
        digest(p.prefix) === a.context &&
        p.prompt.startsWith(p.prefix) &&
        digest(p.curators.slice(0, a.base.length)) === digest(a.base),
      'Changed frozen packet.',
    );
    for (const f of p.files) files.add(f);
    for (const block of p.content) if (block.image_url) images.add(digest(block.image_url));
    for (const [k, r] of Object.entries(arms)) {
      const decisions = values[r.column],
        stats = compareVotes([...values[0]], [...decisions]);
      check(
        /^[KA]{10}$/.test(decisions) && stats.hits === r.tp && stats.kept === r.kept && stats.reference === r.ref,
        'Expanded decisions changed.',
      );
      const s = settings[k];
      if (number <= 16)
        check(
          s.rows[id].decisions === decisions && Math.abs(+s.rows[id].base_usd - r.usd) < 1e-9,
          'Historical joins disagree.',
        );
      else s.rows[id] = { decisions, base_usd: r.usd, status: r.status, cached: r.cached };
    }
    groups.push(g);
    check(seal(root, p) === g.packet, 'Packet copy drift.');
  }
  check(
    files.size === 500 && images.size === 500 && new Set(groups.map((g) => g.id)).size === 50,
    'Repeated photograph or group.',
  );
  for (const [id, s] of Object.entries(settings)) {
    const first = groups.slice(0, 16),
      votes = (x) => first.flatMap((g) => [...x.rows[g.id].decisions]);
    const stats = compareVotes(votes(settings['M-max']), votes(s)),
      r = pilot[id];
    const price = first.reduce((n, g) => n + Number(s.rows[g.id].base_usd), 0);
    check(
      stats.hits === +r.hits &&
        stats.kept === +r.kept &&
        Math.abs(price - r.usd) < 1e-9 &&
        first.filter((g) => s.rows[g.id].status === 'held').length === +r.dialogue_holds,
      'Pilot totals changed for ' + id,
    );
  }
  const archive = seal(root, {
    settings: Object.values(settings),
    reference: 'M-max',
    repeats: old.repeats,
    extension: [],
  });
  return { groups, archive, numeric, expanded: true, replay: true, base: a.base, context: a.context };
}
