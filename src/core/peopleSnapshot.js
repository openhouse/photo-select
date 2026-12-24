// RFC 0022. NFC is a transport detail. Persist the actual archive basename.
import { createHash } from 'node:crypto';
import { sanitizePeople } from '../lib/people.js';

export const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export const held = message => Object.assign(new Error(message), { code:'PEOPLE_SNAPSHOT_HELD' });

const nonblank = value => typeof value === 'string' && !!value.trim();
export function wireName(name) {
  if (!nonblank(name) || /[\\/\u0000-\u001F\u007F]/.test(name) || /^\.{1,2}$/.test(name.trim()))
    throw held('Invalid people lookup filename.');
  return name.trim().normalize('NFC');
}

// Photo Filter keys ignore the extension and case. Never silently give the
// tags from one asset to another just because their lookup keys coincide.
export function assertDistinct(names) {
  const keys = new Set();
  for (const name of names) {
    const normalized = wireName(name);
    const dot = normalized.lastIndexOf('.');
    const key = (dot > 0 ? normalized.slice(0,dot) : normalized).toLowerCase();
    if (keys.has(key)) throw held('People lookup collision. Resolve the filename mapping before selection.');
    keys.add(key);
  }
}

export function assertIdentity(identity) {
  if (!isDigest(identity) && !isDigest(identity?.sha256))
    throw held('Missing or invalid archive identity.');
}

export function parsePage(page, wanted, pinned) {
  const meta = page?.meta;
  if (meta?.schemaVersion !== 1 || !isDigest(meta.corpusSha256) ||
      !Number.isSafeInteger(meta.sourceCount) || meta.sourceCount < 1 ||
      !Array.isArray(page.data) || page.data.length !== wanted.length)
    throw held('Invalid Photo Filter people response.');
  if (pinned && pinned !== meta.corpusSha256) return null;
  return page.data.map((row, i) => {
    if (row?.filename !== wanted[i]) throw held('Photo Filter returned unexpected filenames or order.');
    if (['missing','ambiguous','invalid'].includes(row.status)) return { status:row.status };
    if (!['exact','alias'].includes(row.status) || !Array.isArray(row.people) || !row.people.every(nonblank))
      throw held('Photo Filter returned invalid people evidence.');
    wireName(row.resolvedFilename);
    return { resolvedFilename:row.resolvedFilename, status:row.status, rawPeople:row.people };
  });
}

function freeze(value) {
  if (value && typeof value === 'object') {
    for (const nested of Object.values(value)) freeze(nested);
    Object.freeze(value);
  }
  return value;
}

export function snapshotView(record, {path, digest, reused}) {
  if (record?.schemaVersion !== 1 || !isDigest(record.corpusSha256) ||
      !nonblank(record.policy) || !Array.isArray(record.rows) || !record.rows.length ||
      !(record.previousDigest === null || isDigest(record.previousDigest)))
    throw held('Invalid people snapshot header.');
  assertDistinct(record.rows.map(r => r.filename));
  const index = new Map();
  for (const row of record.rows) {
    assertIdentity(row.identity);
    wireName(row.resolvedFilename);
    if (!['exact','alias'].includes(row.status) || !Array.isArray(row.rawPeople) || !row.rawPeople.every(nonblank))
      throw held('Invalid stored people evidence.');
    row.people = [...new Set(sanitizePeople(row.rawPeople))];
    index.set(row.filename, freeze(row));
  }
  return Object.freeze({
    path, digest, reused, count:index.size, corpusSha256:record.corpusSha256,
    policy:record.policy, previousDigest:record.previousDigest, sourceFreshness:'unknown',
    names:() => index.keys(),
    get(filename) {
      const row = index.get(filename);
      if (!row) throw held('Photograph absent from pinned people snapshot.');
      return row;
    }
  });
}
