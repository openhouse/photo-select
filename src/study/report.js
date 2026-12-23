import fs from 'node:fs';
import path from 'node:path';
import { check, digest, units } from '../core/anthropic.js';
import { trials } from '../core/studyPlan.js';
import { scores, pairs } from '../core/studyScore.js';
import { open, save, read } from './store.js';
import { render, review } from './views.js';

function csv(rows) {
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const line = (cols) => cols.map((v) => '"' + String(v ?? '').replaceAll('"', '""') + '"').join(',');
  return [line(keys), ...rows.map((r) => line(keys.map((k) => r[k])))].join('\n') + '\n';
}
export function publish({ root, db }, c, cohort, cmd, o) {
  check(!o.view || (o.view === 'matched160' && c.legacy), 'Requested view does not match cohort.');
  const dir = fs.mkdtempSync(path.join(root, cmd + '-'));
  const write = (name, text) => fs.writeFileSync(path.join(dir, name), text, { mode: 0o600, flag: 'wx' });
  const archive = c.archive ? open(root, c.archive) : null;
  const entries = Object.values(db.attempts);
  const history = archive?.settings.map((s) => ({ ...s, legacy: true })) || [];
  const usage =
    archive?.extension.map((x) => ({
      arm: x.model + ' ' + x.effort,
      stage_group: x.group.slice(1),
      input_tokens: x.input_tokens,
      cache_read: x.cache_read,
      cache_write: x.cache_write,
      output_tokens: x.output_tokens,
      baseUSD: x.base_usd,
      field: 'decisions',
      usable: x.status === 'ok',
      keep: x.decisions.split('K').length - 1,
      reasons: null,
      turns: null,
      attempt: null,
      elapsed: null,
      status: x.status,
      remote: null,
      model: x.model,
      wire: x.input_sha256,
      chargeReserved: null,
      source: 'historical',
    })) || [];
  if (archive) write('Independent repeats.csv', csv(archive.repeats));
  const additions = Object.entries(db.settings)
    .filter(([key, s]) => !s.probe)
    .map(([key, s]) => {
      const rows = {};
      for (const t of trials(cohort, s, c.groups)) {
        const attempts = entries.filter((a) => a.trial === t.trial || a.repairs === t.trial);
        if (!attempts.length) continue;
        const a = attempts.at(-1);
        for (const x of attempts) {
          if (x.checksum) {
            const raw = read(path.join(root, 'raw-' + x.id + '.json'));
            check(raw.checksum === x.checksum && digest(raw.record) === x.checksum, 'Receipt drift.');
          }
          usage.push({
            arm: key,
            stage_group: t.group,
            input_tokens: x.usage
              ? x.usage.input_tokens + x.usage.cache_creation_input_tokens + x.usage.cache_read_input_tokens
              : undefined,
            cache_read: x.usage?.cache_read_input_tokens,
            cache_write: x.usage?.cache_creation_input_tokens,
            output_tokens: x.usage?.output_tokens,
            baseUSD: x.charge == null ? '' : x.charge / units,
            field: 'decisions',
            usable: x.state === 'ok',
            keep: x.decisions?.split('K').length - 1 || 0,
            reasons: x.decisions?.length,
            turns: x.answer ? open(root, x.answer).minutes.length : null,
            attempt: x.id,
            elapsed: x.ended - x.started,
            status: x.event || x.state,
            remote: x.providerId,
            model: x.returnedModel,
            wire: x.wire,
            chargeReserved: x.reserve / units,
            source: 'new',
          });
        }
        const sum = (k) => attempts.reduce((n, x) => n + x.usage?.[k], 0);
        const input_tokens =
          sum('input_tokens') + sum('cache_read_input_tokens') + sum('cache_creation_input_tokens');
        rows[t.group] = {
          status: a.state,
          decisions: a.decisions,
          answer: a.answer,
          input_tokens,
          cache_read: sum('cache_read_input_tokens'),
          elapsed: attempts.reduce((n, x) => n + x.ended - x.started, 0),
          base_usd: attempts.every((x) => Number.isSafeInteger(x.charge))
            ? attempts.reduce((n, x) => n + x.charge, 0) / units
            : null,
        };
      }
      return {
        id: key,
        label: [s.model, s.effort, s.transport, '#' + s.rep, key.slice(0, 5)].join(' '),
        model: s.model,
        effort: s.effort,
        route: s.transport,
        trial: s.rep,
        rows,
      };
    });
  const settings = history.concat(additions);
  const ref = archive
    ? history.find((s) => s.id === archive.reference)
    : additions.find((s) => s.id === db.reference) || additions[0];
  const rows = scores(c.groups, settings, ref),
    same = rows.find((r) => r.same);
  const seed = o.seed || cohort,
    matched = rows.filter((r) => r.complete);
  if (cmd === 'review') {
    check(
      o.blind && c.replay && same?.complete && matched.length >= 2,
      'Blind review requires packets and two complete settings.',
    );
    review({ root, write, groups: c.groups, matched, seed, open });
    save(path.join(root, 'latest-review.json'), {
      dir: path.basename(dir),
      cohort,
      ids: matched.map((r) => r.id),
    });
    return { dir, entry: path.join(dir, 'index.html') };
  }
  const index = path.join(root, 'latest-review.json');
  const blind = fs.existsSync(index) ? read(index) : null;
  const pairRows = pairs(rows, c.groups, seed);
  const reviewKeys = blind?.cohort === cohort ? new Set(blind.ids) : new Set();
  write(
    'Coverage.csv',
    csv(
      rows.flatMap((r) =>
        c.groups.map((g) => ({
          setting: r.id,
          group: g.id,
          status: r.rows[g.id]?.status ?? 'absent',
          baseUSD: r.rows[g.id]?.base_usd,
          source: r.legacy ? 'archive' : 'new',
          input_sha256: g.input,
        })),
      ),
    ),
  );
  write('Pairs.csv', csv(pairRows));
  write(
    'Matched decisions.csv',
    csv(
      c.groups.flatMap((g, i) =>
        g.frames.map((f, j) => ({
          group: i + 1,
          sample: { P: 'pilot', S: 'Stage I', F: 'fresh' }[g.id[0]],
          source_group: g.id.slice(1),
          frame: f.split(':')[1],
          ...Object.fromEntries(
            rows.map((r) => [r.label, { K: 'keep', A: 'aside' }[r.rows[g.id]?.decisions?.[j]]]),
          ),
        })),
      ),
    ),
  );
  const summary = (r) => ({
    model: r.legacy ? r.label.split(' ' + r.effort)[0] : r.model,
    effort: r.effort,
    route: r.route,
    reference: r.same ? 'True' : 'False',
    matched160_n: r.n,
    matched160_ref: r.reference,
    matched160_tp: r.hits,
    matched160_recall: r.recall,
    matched160_miss: r.miss,
    matched160_kept: r.kept,
    matched160_extra: r.extra,
    matched160_precision: r.precision,
    matched160_agreement: r.agreement,
    matched160_usd: r.usd,
    matched160_usd40: r.usd40,
    trial: r.trial,
    frontier: r.frontier,
    complete: r.complete,
    missing: r.missing.join(' '),
    usdDecision: r.usdDecision,
    cacheReadShare: r.readShare,
    aggregateElapsedMs: r.elapsedMs,
    source: r.legacy ? 'historical' : 'new',
    id: r.id,
  });
  write('Recall versus cost.csv', csv(rows.map(summary)));
  if (c.legacy)
    for (const [name, groups] of [
      ['Pilot', c.groups.slice(0, 4)],
      ['Later', c.groups.slice(4)],
    ])
      write(name + '.csv', csv(scores(groups, settings, ref).map(summary)));
  write('New usage.csv', csv(usage));
  const probes = entries.filter((a) => a.setting.probe);
  write(
    'Cache probes.csv',
    csv(
      probes.map((a) => ({
        id: a.id,
        model: a.setting.model,
        route: a.setting.transport,
        rep: a.setting.rep,
        started: a.started,
        elapsed: a.ended - a.started,
        read: a.usage?.cache_read_input_tokens,
        write: a.usage?.cache_creation_input_tokens,
        coverage: a.coverage,
        usd: a.charge / units,
        status: a.state,
      })),
    ),
  );
  const probeGroups = new Map();
  for (const a of probes) {
    const k = digest([a.run, a.setting]);
    if (!probeGroups.has(k)) probeGroups.set(k, []);
    probeGroups.get(k).push(a);
  }
  write(
    'Cache trials.csv',
    csv(
      [...probeGroups.values()].map((as) => {
        const first = as[0],
          prefix = first.usage?.cache_read_input_tokens + first.usage?.cache_creation_input_tokens;
        const passes = (a) =>
          a.state === 'ok' &&
          prefix > 0 &&
          a.usage.cache_read_input_tokens >= 0.95 * prefix &&
          !a.usage.cache_creation_input_tokens;
        return {
          run: first.run,
          model: first.setting.model,
          route: first.setting.transport,
          rep: first.setting.rep,
          requests: as.length,
          target: 543032,
          counted: first.estimate,
          measured: prefix,
          single: as[1] ? passes(as[1]) : null,
          both: as.length === 4 ? as.slice(2).every(passes) : null,
        };
      }),
    ),
  );
  const result = {
    complete: matched.length,
    reference: same?.kept ?? null,
    frontier: rows.filter((r) => r.frontier).length,
  };
  const manifest = {
    ...result,
    created: new Date().toISOString(),
    seed,
    cohort,
    referenceId: ref?.id,
    groups: c.groups,
    settings: db.settings,
    archive: c.archive,
  };
  write('provenance.json', JSON.stringify(manifest, null, 2));
  write(
    'Summary.md',
    [
      '# Photo Select comparison',
      manifest.created,
      'Cohort ' + cohort,
      'Reference ' + (ref?.label || 'awaiting a decision') + ' · ' + (same?.kept ?? 'pending') + ' selections.',
      result.complete +
        ' complete settings. ' +
        result.frontier +
        ' on the frontier. The original reference is excluded from ranking.',
      'Historical base USD from archived usage. New results use metered base USD at the setting tariff. Partial trials are excluded.',
      'Pairs use 1,000 paired whole-group bootstrap draws within sample. Seed ' +
        seed +
        '. This sample cannot establish archive-wide quality. Human review remains open.',
      ...(archive
        ? [
            '## Independent repeats',
            ...archive.repeats.map(
              (r) =>
                r.setting +
                ' · ' +
                r.hits +
                '/' +
                r.reference +
                ' on ' +
                r.groups.join(', ') +
                '. Missing matched groups ' +
                r.missing.join(', '),
            ),
          ]
        : []),
      '## Exclusions',
      ...rows
        .filter((r) => !r.complete)
        .map((r) => '- ' + r.label + ' · missing or unpriced ' + r.missing.join(' ')),
    ].join('\n\n'),
  );
  render({
    write,
    rows,
    groups: c.groups,
    ref,
    paired: pairRows,
    reviewKeys,
    blind: blind?.cohort === cohort ? blind.dir : null,
  });
  return { ...result, dir, entry: path.join(dir, 'index.html') };
}
