// RFC 0022 proposal model only. Strings simulate private durable storage.
// The positive wire fixture uses the real prefetcher, tag sanitizer and curator selection.
import { readFileSync } from 'node:fs';
import { createPeoplePrefetcher } from '../src/peoplePrefetch.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { finalizeCurators } from '../src/core/finalizeCurators.js';
import { sanitizePeople } from '../src/lib/people.js';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const names = n => Array.from({length:n}, (_, i) => `photo-${i}.jpg`);
const page = (files, version = 'A') => ({
  meta: {schemaVersion:1, corpusSha256: hash(version)},
  data: files.map(filename => ({filename, resolvedFilename:filename, status:'exact', people:[version]}))
});

function acquire(disk, files, lookup) {
  if (disk.bytes) {
    assert.equal(hash(disk.bytes), disk.pin);
    const prior = JSON.parse(disk.bytes);
    assert.deepEqual(prior.rows.map(r => r.filename), files);
    return prior;
  }
  if (new Set(files).size !== files.length) return 'HOLD';
  const rows = [];
  let corpus;
  for (let i = 0; i < files.length; i += 500) {
    const wanted = files.slice(i, i + 500);
    const chunk = lookup(wanted, corpus);
    if (!chunk) return 'WAIT';
    const {data, meta} = chunk;
    if (meta?.schemaVersion !== 1 || !/^[a-f0-9]{64}$/.test(meta?.corpusSha256 ?? '')) return 'HOLD';
    corpus ??= meta.corpusSha256;
    if (meta.corpusSha256 !== corpus) return 'RESTART';
    if (!Array.isArray(data) || data.length !== wanted.length) return 'HOLD';
    for (const [j, r] of data.entries()) {
      if (r?.filename !== wanted[j] || typeof r.resolvedFilename !== 'string' || !r.resolvedFilename.trim() ||
           !['exact', 'alias'].includes(r.status) ||
          !Array.isArray(r.people) || !r.people.every(p => typeof p === 'string' && p.trim())) return 'HOLD';
      rows.push({...r, people:[...new Set(sanitizePeople(r.people))]});
    }
  }
  const bytes = JSON.stringify({corpus, rows});
  Object.assign(disk, {bytes, pin:hash(bytes)});
  return JSON.parse(bytes);
}

test('outages and mixed generations never publish a partial snapshot', () => {
  const disk = {}, files = names(501);
  assert.equal(acquire(disk, files, () => null), 'WAIT');
  assert.equal(acquire(disk, files, (f, h) => h ? null : page(f)), 'WAIT');
  assert.equal(acquire(disk, files, (f, h) => page(f, h ? 'B' : 'A')), 'RESTART');
  assert.deepEqual(disk, {});
  const result = acquire(disk, files, f => page(f, 'B'));
  assert.equal(result.corpus, hash('B'));
  assert.equal(result.rows.filter(r => r.people[0] === 'B').length, 501);
});

test('invalid responses and unresolved sources cannot become empty people lists', () => {
  const files = names(2);
  assert.equal(acquire({}, [files[0], files[0]], page), 'HOLD');
  for (const corrupt of [
    p => { p.meta.schemaVersion = 0; }, p => { p.data[0].resolvedFilename = null; },
    p => p.data.pop(), p => p.data.reverse(), p => { p.data[1] = p.data[0]; },
    p => { p.meta.corpusSha256 = 'bad'; }, p => { p.data = {}; },
    ...[null, 'A', [42], [' '], undefined].map(v => p => { p.data[0].people = v; }),
    ...['ambiguous','invalid','missing'].map(status => p => Object.assign(p.data[0], {status, people:[]}))
  ]) {
    const disk = {}, chunk = page(files);
    corrupt(chunk);
    assert.equal(acquire(disk, files, () => chunk), 'HOLD');
    assert.deepEqual(disk, {});
  }
});

test('a pinned selection survives restart and level changes without a lookup', () => {
  const disk = {}, files = names(4), input = page(files);
  input.data[2].people = ['B', 'B', 'unknown'];
  input.data[3].people = [];
  const first = acquire(disk, files, () => input);
  assert.deepEqual(first.rows[3].people, []);
  assert.deepEqual(finalizeCurators(['Panel'], first.rows).added, ['A']);
  first.rows[0].people.length = 0;
  const resume = (d, f = files) => acquire(d, f, () => assert.fail('unexpected lookup'));
  const second = resume(structuredClone(disk)).rows.slice(0, 2);
  assert.deepEqual(finalizeCurators(['Panel'], second).added, ['A']);
  assert.throws(() => resume(disk, files.toReversed()));
  assert.throws(() => resume({...disk, bytes:disk.bytes + ' '}));
});

test('an uncertain paid claim survives a crash without a second submission', () => {
  const disk = {}, calls = [];
  const send = d => { if (d.claim) return 'HOLD'; d.claim = 'group'; calls.push(d.claim); };
  send(disk);
  assert.equal(send(structuredClone(disk)), 'HOLD');
  assert.deepEqual(calls, ['group']);
});

test('170,000 synthetic photographs require 340 bulk requests', () => {
  let calls = 0;
  const result = acquire({}, names(170000), f => { calls++; return page(f); });
  assert.equal(result.rows.length, 170000);
  assert.equal(calls, 340);
});

test('Photo Filter page agrees with both the existing client and proposed snapshot', async () => {
  const {request, response} = JSON.parse(readFileSync(new URL('./people-page.json', import.meta.url)));
  let cached;
  const client = createPeoplePrefetcher({
    apiBase:'http://synthetic.invalid',
    fetchImpl:async (url, options) => {
      assert.equal(url, 'http://synthetic.invalid/api/photos/by-filenames/persons');
      assert.deepEqual(JSON.parse(options.body), request);
      return {ok:true, status:200, json:async () => structuredClone(response)};
    },
    commitEntries:entries => { cached = entries; }
  });
  const bulk = await client.prefetch(request.filenames);
  assert.equal(bulk.mode, 'bulk');
  const copy = acquire({}, request.filenames, () => response);
  assert.equal(bulk.corpusSha256, copy.corpus);
  assert.deepEqual([...cached], copy.rows.map(r => [r.filename,r.people]));
  assert.deepEqual(finalizeCurators(['Panel'],copy.rows).added, ['Robin']);
});
