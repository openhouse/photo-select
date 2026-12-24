// Offline comparison of two trusted checkouts. Neither HTTP nor the paid scheduler runs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { createPeoplePrefetcher } from '../src/peoplePrefetch.js';

const root = process.argv[2];
assert(root, 'Pass the path to a trusted Photo Filter checkout with installed dependencies.');
process.env.PF_ENV_FILE = '/dev/null';
const moduleAt = file => import(pathToFileURL(resolve(root, file)).href);
const { createPeopleIndexService, buildPeopleSnapshot } = await moduleAt('backend/services/people-index.js');
const { normalizeLookupFilename } = await moduleAt('backend/controllers/api/filename-controller.js');
assert.deepEqual(readFileSync(resolve(root, 'evals/people-page.json')), readFileSync(new URL('./people-page.json', import.meta.url)));

const originals = Array.from({length:170000}, (_, i) => i ? 'frame-' + i + '.jpg' : 'Cafe\u0301.jpg');
// The test adapter models the proposed normalization step before the existing prefetcher.
const normalized = originals.map(normalizeLookupFilename);
assert.equal(new Set(normalized.map(r => r.lookupKey)).size, originals.length);
const files = normalized.map(r => r.filename);
assert.equal(files[0], 'Café.jpg');
assert.equal(normalized[0].lookupKey, normalizeLookupFilename('CAFÉ.png').lookupKey);
const rows = files.map((filename, i) => ({ filename, persons: i % 3 ? ['Robin'] : [] }));
let reads = 0, pages = 0, commits = 0, digest;
const service = createPeopleIndexService({
  listSources: async () => [{albumUUID:'fixture', relativePath:'synthetic/photos.json'}],
  buildSnapshot: sources => buildPeopleSnapshot(sources, {
    openSource() { reads++; return Readable.from([Buffer.from(JSON.stringify(rows))]); }
  })
});
const client = createPeoplePrefetcher({
  apiBase: 'http://fixture.invalid',
  async fetchImpl(url, options) {
    assert.equal(url, 'http://fixture.invalid/api/photos/by-filenames/persons');
    const req = JSON.parse(options.body);
    assert.equal(req.refresh, pages ? 'snapshot' : 'verify');
    assert.equal(req.expectedCorpusSha256, digest);
    assert.equal(req.filenames.length, 500);
    const result = await service.resolve(req.filenames, req);
    digest ??= result.meta.corpusSha256;
    assert.equal(result.meta.corpusSha256, digest);
    pages++;
    return {ok:true, status:200, json:async () => result};
  },
  commitEntries(entries) {
    commits++;
    assert.equal(pages, 340);
    assert.equal(entries.size, rows.length);
    for (const row of rows) assert.deepEqual(entries.get(row.filename), row.persons);
  }
});
const receipt = await client.prefetch(files);
assert.equal(receipt.mode, 'bulk');
assert.equal(receipt.corpusSha256, digest);
assert.deepEqual([pages, reads, commits], [340, 1, 1]);
console.log(JSON.stringify({photos:files.length, pages, reads, commits, modelRequests:0}));
