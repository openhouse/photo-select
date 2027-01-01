// A label belongs to one frozen group. It never becomes an archive filename.
import { check, digest } from './anthropic.js';

export const labelFor = i => 'P' + String(i + 1).padStart(2, '0') + '.jpg';

export function labelMap(level, items) {
  check(Number.isSafeInteger(level) && level > 0 && items.length && items.length <= 10, 'Invalid short label group.');
  const entries = items.map(({ id, filename, hash, preparedHash }, i) => {
    check(id === digest(filename) && [hash, preparedHash].every(h => /^[a-f0-9]{64}$/.test(h)),
      'Missing label evidence.');
    return [labelFor(i), id, hash, preparedHash];
  });
  check(new Set(entries.map(x => x[1])).size === entries.length, 'Repeated label target.');
  return { version: 1, level, entries };
}

export const labelBinding = w => digest([w.labels, w.requestHash, w.role, w.roster, w.files]);

export function ballotWire(w) {
  if (!w.labels) return w;
  const names = w.files.map((_, i) => labelFor(i));
  check(w.labels.version === 1 && w.labelBinding === labelBinding(w) &&
    w.labels.entries.length === names.length &&
    w.labels.entries.every(([label, id], i) => label === names[i] &&
      id === w.filenameHashes[i] && id === digest(w.files[i])), 'Changed short label map.');
  return { ...w, files: names, filenameHashes: names.map(digest) };
}

export function restoreLabels(w, vote) {
  if (!w.labels || !vote) return vote;
  const names = new Map(w.labels.entries.map(([label], i) => [label, w.files[i]]));
  const decisions = vote.decisions.map(row => {
    check(names.has(row.filename), 'Unknown or duplicate short label.');
    const filename = names.get(row.filename);
    names.delete(row.filename);
    return { ...row, filename };
  });
  check(!names.size, 'Missing short label.');
  return { ...vote, decisions };
}

// Only two known transcription patterns. Refuse zero changes and edits to
// the capture second, camera filename, extension or disambiguating suffix.
export function possibleOriginal(name, observed) {
  for (const m of name.matchAll(/_\d{11}_o(?=[._-]| \([1-9]\d*\)\.jpg$)/g))
    if (name.slice(0, m.index) + name.slice(m.index + m[0].length) === observed) return true;
  const stamp = /^(\d{8}T(?:[01]\d|2[0-3])[0-5]\d[0-5]\d)(\d{6})(Z-(?:DSCF|IMG_)\d{4}\.jpg)$/;
  const a = stamp.exec(name), b = stamp.exec(observed);
  if (!a || !b || a[1] !== b[1] || a[3] !== b[3]) return false;
  const changes = [...a[2]].filter((c,i) => c !== b[2][i]).length;
  return changes > 0 && changes <= 3;
}

// Original full names without editorial guidance. The absence of an edition
// on a canonical assignment identifies the earlier, directed prompt.
export const plainFilenames = Object.freeze({ canonicalFilenames: true, filenameEdition: 2 });

export function plainEdition(value) {
  if (value.filenameEdition === undefined) return false;
  check(value.filenameEdition === 2 && value.canonicalFilenames === true,
    'Unknown or conflicting filename edition.');
  return true;
}

// An assigned reader pins the request format for both readers, even if the
// other is still deferred. Never infer the format from a filename like P01.jpg.
export function filenameMode(row, level) {
  let mode;
  for (const side of [row?.luna, row?.meta]) {
    const w = side?.wire;
    if (!w) {
      check(!side?.attempts?.length && !side?.deferred && !side?.receipt, 'Missing assigned request.');
      continue;
    }
    check(!w.labels || (w.labels.level === level && !w.canonicalFilenames), 'Changed filename binding.');
    const current = plainEdition(w) ? 'plain' : w.labels ? 'short' : w.canonicalFilenames ? 'canonical' : 'legacy';
    check(!mode || current === mode, 'Readers have conflicting filename formats.');
    mode = current;
  }
  if (!mode || mode === 'plain') return plainFilenames;
  if (mode === 'short') return { shortLabels: level };
  return mode === 'legacy' ? {} : { canonicalFilenames: true };
}
