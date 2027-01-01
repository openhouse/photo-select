// RFC 0024. Read the source only. Private items contain paths and people.
// No provider, Photo Filter refresh, staging or shared image cache here.
import path from 'node:path';
import { constants as C } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { SUPPORTED_EXTENSIONS } from '../config.js';
import { assertDistinct, hash, isDigest } from '../core/peopleSnapshot.js';
import { labelPolicy, peoplePaths, readPin } from '../selectionPeople.js';
import { readPeopleSnapshot } from '../peopleSnapshot.js';
import { renderSurrogate, surrogateSettings } from '../imagePreprocessor.js';

function requireInput(ok, message = 'Paired input changed. Check the original archive.') {
  if (!ok) throw Object.assign(Error(message), { code: 'PAIR_INPUT_HELD' });
}

const optional = (file) =>
  lstat(file).catch((e) => {
    if (e.code !== 'ENOENT') throw e;
  });
const archivePath = (dir, n) => path.join(dir, '_level-' + String(n).padStart(3, '0'));
async function requireDirectory(dir) {
  requireInput(
    (await lstat(dir)).isDirectory() && (await realpath(dir)) === dir,
    'Expected an independent input directory.'
  );
}

// The caller holds the workspace, selection and ordinary level locks through use.
export async function resolveInput({ dir, level = 1, basis = 'fresh' }) {
  requireInput(Number.isSafeInteger(level) && level > 0 && ['fresh', 'adopt-luna', 'catch-up'].includes(basis));
  requireInput(basis !== 'catch-up' || level === 1, 'Catch-up requires the full first level.');
  requireInput((await lstat(path.resolve(dir))).isDirectory(), 'Source must be a directory.');
  let sourceDir = await realpath(dir);
  requireInput(
    !/^(_level-\d+|_keep|_aside)$/i.test(path.basename(sourceDir)),
    'Provide the original project directory and the intended level.'
  );
  const priorArchiveDirs = [];
  for (let n = 1; n < level; n++) {
    const prior = archivePath(sourceDir, n);
    await requireDirectory(prior);
    priorArchiveDirs.push(prior);
    sourceDir = path.join(sourceDir, '_keep');
    await requireDirectory(sourceDir);
  }
  const archive = archivePath(sourceDir, level);
  const archived = await optional(archive);
  if (archived) await requireDirectory(archive);
  else requireInput(basis === 'fresh', 'Adoption requires a complete level archive.');
  return { sourceDir, archiveDir: archived ? archive : sourceDir, priorArchiveDirs };
}

async function imageNames(dir) {
  await requireDirectory(dir);
  const names = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!SUPPORTED_EXTENSIONS.includes(path.extname(entry.name).toLowerCase())) continue;
    requireInput(entry.isFile(), 'Expected ordinary image files without aliases.');
    names.push(entry.name);
  }
  assertDistinct(names);
  return names.sort();
}

function stamp(s) {
  requireInput(s.isFile() && s.nlink === 1n, 'Source evidence must be regular single-link files.');
  return [s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs].join(':');
}
const generation = async (file) => stamp(await lstat(file, { bigint: true }));
async function directoryGeneration(dir) {
  const st = await lstat(dir, { bigint: true });
  requireInput(st.isDirectory());
  return [st.dev, st.ino, st.ctimeNs, st.mtimeNs].join(':');
}

// Hash and render from the same byte buffer, then discard it before the next item.
async function readOnce(file, expected) {
  const handle = await open(file, C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK);
  try {
    const before = stamp(await handle.stat({ bigint: true }));
    if (expected !== undefined) requireInput(before === expected);
    const bytes = await handle.readFile();
    requireInput(before === stamp(await handle.stat({ bigint: true })) && before === (await generation(file)));
    return { bytes, stamp: before };
  } finally {
    await handle.close();
  }
}

const marker = async (dir) => ({
  ok: await generation(path.join(dir, '.ok')),
  manifest: await generation(path.join(dir, '.manifest.json')),
});

async function archiveIndex(dir, names) {
  const edition = await marker(dir);
  const { bytes } = await readOnce(path.join(dir, '.manifest.json'), edition.manifest);
  const map = JSON.parse(bytes);
  requireInput(
    map && Object.keys(map).length === names.length && names.every((n) => isDigest(map[n]?.sha256)),
    'Incomplete level manifest. Check the archived photographs.'
  );
  return { map, edition: { ...edition, digest: hash(bytes) } };
}

async function verifyClosed(archive) {
  requireInput(
    !(await imageNames(path.dirname(archive))).length,
    'The source level has unfiled photographs. Wait for exclusive handoff.'
  );
  const batch = path.join(archive, '.batch');
  if (await optional(batch)) {
    await requireDirectory(batch);
    requireInput(
      !(await optional(path.join(batch, 'billing-pause.json'))),
      'A billing hold remains in the original level.'
    );
    // Use the same on-disk checks as the ordinary scheduler. No API client.
    const { readPriorHold, checkHistory } = await import('../providers/flexWindow.js');
    const { existing } = await import('../providers/openaiQueue.js');
    const prior = await readPriorHold(archive);
    requireInput(!prior?.names.size, 'Outstanding requests in the original level.');
    const order = await existing(path.join(batch, 'queued-order-v1.json'));
    if (order?.flex) {
      const { safeId } = await import('../providers/openai-batch.js');
      await checkHistory(archive, [], order, prior, safeId);
    }
  }
}

async function verifyPartition(dir, previous, map, keeps, keepMap) {
  const asideDir = path.join(path.dirname(dir), '_aside');
  const aside = (await optional(asideDir)) ? await imageNames(asideDir) : [];
  const remaining = new Set(previous);
  requireInput(
    aside.every((n) => remaining.delete(n)) &&
      keeps.every((n) => remaining.delete(n) && (!keepMap || keepMap[n].sha256 === map[n].sha256)) &&
      !remaining.size,
    'Keep and aside membership must cover the complete archived level exactly once.'
  );
  return aside.length;
}

const materialized = (dir, location, name) =>
  path.join(dir, location === 'source' ? '' : '_' + location, name);

// Bind both the immutable archive and the ordinary writer's last filing.
// A partial level may contain original photographs in all three buckets.
async function predecessor({ sourceDir, archiveDir }) {
  const batch = path.join(archiveDir, '.batch');
  const dirs = [sourceDir, path.join(sourceDir, '_keep'), path.join(sourceDir, '_aside'), batch];
  const stamps = [];
  for (const dir of dirs) {
    if (await optional(dir)) {
      await requireDirectory(dir);
      stamps.push(await directoryGeneration(dir));
    } else stamps.push(null);
  }
  for (const leaf of ['jobs.ndjson', 'queued-order-v1.json']) {
    const file = path.join(batch, leaf);
    stamps.push((await optional(file)) ? await generation(file) : null);
  }
  requireInput(
    !(await optional(path.join(batch, 'billing-pause.json'))),
    'A billing hold remains in the original level.'
  );
  const review = await optional(path.join(sourceDir, 'NEEDS_REVIEW'));
  requireInput(!review || (review.isFile() && !review.size), 'Reconcile the original review queue first.');
  return stamps;
}

async function inspectPartial(paths) {
  const { sourceDir, archiveDir } = paths;
  requireInput(sourceDir !== archiveDir && !paths.priorArchiveDirs.length);
  const before = await predecessor(paths);
  const keeps = path.join(sourceDir, '_keep');
  requireInput(!(await optional(archivePath(keeps, 2))) &&
    !(await optional(path.join(keeps, '_keep'))) && !(await optional(path.join(keeps, '_aside'))),
    'Catch-up requires a first level without an existing second cut.');
  const names = await imageNames(archiveDir);
  const current = await archiveIndex(archiveDir, names);
  const locations = new Map();
  const remaining = new Set(names);
  for (const location of ['source', 'keep', 'aside']) {
    const dir = materialized(sourceDir, location, '');
    if (!(await optional(dir))) continue;
    for (const n of await imageNames(dir)) {
      requireInput(remaining.delete(n), 'Unknown or multiply filed photograph.');
      locations.set(n, location);
    }
  }
  requireInput(!remaining.size, 'Incomplete first-level membership.');
  requireInput(isDeepStrictEqual(before, await predecessor(paths)));
  return {
    names,
    expected: current.map,
    editions: [{ dir: archiveDir, ...current.edition }],
    excludedAsides: 0,
    locations,
    history: before,
  };
}

async function checkLocation(inv, item) {
  requireInput(item.stamp === await generation(item.path));
  if (inv.basis === 'catch-up') {
    requireInput(['source', 'keep', 'aside'].includes(item.location) &&
      item.filingStamp === await generation(materialized(inv.sourceDir, item.location, item.filename)));
  }
}

// Every prior input must appear in exactly one of the asides and the subsequent
// level. Keepers can have moved deeper, so read the next archive when present.
async function inspectLevel({ sourceDir, archiveDir, priorArchiveDirs }) {
  const archived = sourceDir !== archiveDir;
  if (archived) await verifyClosed(archiveDir);
  else
    for (const bucket of ['_keep', '_aside'])
      requireInput(
        !(await optional(path.join(sourceDir, bucket))),
        'Incomplete prior selection. Restore the level archive.'
      );
  const names = await imageNames(archiveDir);
  const current = archived ? await archiveIndex(archiveDir, names) : null;
  let nextNames = names,
    nextMap = current?.map,
    expected = nextMap,
    excludedAsides = 0;
  const editions = [];
  if (current) {
    editions.push({ dir: archiveDir, ...current.edition });
    const kept = path.join(sourceDir, '_keep');
    if (await optional(kept)) await requireDirectory(kept);
    const nextLevel = archivePath(kept, priorArchiveDirs.length + 2);
    if (await optional(nextLevel)) {
      const survivors = await imageNames(nextLevel);
      const next = await archiveIndex(nextLevel, survivors);
      editions.push({ dir: nextLevel, ...next.edition });
      await verifyPartition(archiveDir, names, current.map, survivors, next.map);
    } else {
      const survivors = (await optional(kept)) ? await imageNames(kept) : [];
      await verifyPartition(archiveDir, names, current.map, survivors);
    }
  }
  for (const dir of [...priorArchiveDirs].reverse()) {
    await verifyClosed(dir);
    const previous = await imageNames(dir);
    const { map, edition } = await archiveIndex(dir, previous);
    excludedAsides += await verifyPartition(dir, previous, map, nextNames, nextMap);
    editions.push({ dir, ...edition });
    expected ??= map;
    nextMap = map;
    nextNames = previous;
  }
  return { names, expected, editions, excludedAsides };
}

async function peopleBinding({ dir, peopleFile, policyPath, noPeople }) {
  const { pin, dir: store } = await peoplePaths(dir);
  const prior = await readPin(pin);
  if (noPeople) {
    requireInput(
      !peopleFile && !policyPath && (!prior || prior === 'disabled'),
      'Explicit no-people mode conflicts with people evidence.'
    );
    return { peoplePin: prior ?? null, peopleEdition: 'disabled', peoplePolicy: 'disabled' };
  }
  const file = peopleFile || (isDigest(prior) ? path.join(store, prior + '.json') : null);
  requireInput(
    file &&
      (!prior ||
        (prior === path.basename(file, '.json') && (await readPin(path.join(store, 'current'))) === prior)),
    'A verified private people snapshot is required. Supply --people-file or explicitly choose --no-people.'
  );
  return {
    peoplePin: prior ?? null,
    peopleEdition: path.basename(file, '.json'),
    peopleStamp: await generation(file),
    peopleFile: file,
    peoplePolicy: (await labelPolicy(policyPath)).policy,
  };
}

export async function bounded(rows, workers, signal, onProgress, task) {
  let cursor = 0,
    done = 0,
    failed;
  const width = Number.isSafeInteger(workers) ? Math.min(8, Math.max(1, workers)) : 4;
  await Promise.all(
    Array.from({ length: Math.min(width, rows.length) }, async () => {
      while (!failed && cursor < rows.length) {
        try {
          signal?.throwIfAborted();
          const i = cursor++;
          await task(rows[i], i);
          if (++done % 1000 === 0 || done === rows.length) onProgress?.({ count: done, total: rows.length });
        } catch (error) {
          failed = error;
        }
      }
    })
  );
  if (failed) throw failed;
}

// A v2 fresh run may never disguise a predecessor as an unattempted selection.
// A single directory scan here is sufficient. verifyEdition binds membership
// throughout the run, so the other reader never pays for an extra full scan.
async function requireUnstarted({ sourceDir, archiveDir, priorArchiveDirs }) {
  const prior = /^(?:_level-\d+|_keep|_aside|NEEDS_REVIEW|\.batch|\.photo-select-people-v1|\.photo-materialization|minutes-.*\.json)$/i;
  requireInput(
    sourceDir === archiveDir && !priorArchiveDirs.length && !(await readdir(sourceDir)).some(n => prior.test(n)),
    'Prior selection detected. Reconcile the original level and use catch-up.'
  );
}

export async function inventory({
  dir,
  version,
  level = 1,
  basis = 'fresh',
  peopleFile,
  policyPath,
  noPeople = false,
  onProgress,
  signal,
  workers,
  pilotFirst = false,
}) {
  const paths = await resolveInput({ dir, level, basis });
  requireInput(!pilotFirst || (version === 2 && basis === 'catch-up' && level === 1));
  const membership = await directoryGeneration(paths.archiveDir);
  if (version === 2 && basis === 'fresh') await requireUnstarted(paths);
  const { names, expected, editions, excludedAsides, locations, history } =
    basis === 'catch-up' ? await inspectPartial(paths) : await inspectLevel(paths);
  const options = {
    dir: await realpath(dir),
    ...(version === 2 && { version }),
    ...(pilotFirst && { pilotFirst }),
    level,
    basis,
    noPeople,
    ...(policyPath && { policyPath: path.resolve(policyPath) }),
    ...(peopleFile && { peopleFile: path.resolve(peopleFile) }),
  };
  const binding = await peopleBinding(options);
  const snapshot = noPeople ? null : await readPeopleSnapshot(binding.peopleFile);
  const labels = await labelPolicy(options.policyPath);
  if (snapshot)
    requireInput(
      snapshot.policy === binding.peoplePolicy && snapshot.policy === labels.policy,
      'The identity policy differs from the original people edition.'
    );
  const settings = surrogateSettings();
  const items = new Array(names.length);
  await bounded(names, workers, signal, onProgress, async (filename, index) => {
    const file = path.join(paths.archiveDir, filename);
    const row = snapshot?.get(filename);
    const identity = typeof row?.identity === 'string' ? row.identity : row?.identity?.sha256;
    // A pinned manifest is an expectation, never a substitute for checking pixels.
    // Stage only the complete partition, people edition and both file generations.
    if (pilotFirst) {
      const location = locations.get(filename);
      const digest = expected[filename].sha256;
      requireInput(!snapshot || (row && identity === digest), 'Missing or mismatched pinned identity.');
      items[index] = {
        id: hash(filename), filename, path: file, hash: digest, location,
        stamp: await generation(file),
        filingStamp: await generation(materialized(paths.sourceDir, location, filename)),
        people: row ? labels.apply(row.people) : [],
      };
      return;
    }
    const { bytes, stamp } = await readOnce(file);
    const digest = hash(bytes);
    requireInput(
      (!expected || expected[filename].sha256 === digest) && (!row || identity === digest),
      'Source image differs from the archive or pinned people identity.'
    );
    let filing;
    if (locations) {
      const location = locations.get(filename);
      const physical = await readOnce(materialized(paths.sourceDir, location, filename));
      requireInput(hash(physical.bytes) === digest, 'Filed image differs from the first-level archive.');
      filing = { location, filingStamp: physical.stamp };
    }
    const prepared = await renderSurrogate(bytes, settings);
    items[index] = {
      id: hash(filename),
      filename,
      path: file,
      ...filing,
      hash: digest,
      stamp,
      preparedHash: hash(prepared),
      preparedBytes: prepared.length,
      people: row ? labels.apply(row.people) : [],
    };
  });
  const inv = { ...options, ...paths, ...binding, editions, excludedAsides, membership, ...(history && { history }), settings, items };
  await verifyEdition(inv);
  return inv;
}

// Only the strict decoder can report a damaged JPEG. Never downgrade a failed
// read, changed filing, unsupported format, allocation error or receipt mismatch.
const brokenJPEG = /^(?:Input buffer has corrupt header: )?VipsJpeg: (?:Corrupt JPEG data: bad Huffman code|premature end of JPEG image|JPEG datastream contains no image)$/i;

export async function prepareItem(item, binding, failures, record, store) {
  const start=performance.now();
  requireInput(item.id === hash(item.filename) && path.basename(item.path) === item.filename);
  const { bytes } = await readOnce(item.path, item.stamp);
  const read=performance.now();
  record?.('read',read-start);
  requireInput(hash(bytes) === item.hash);
  if (binding) {
    requireInput(binding.pilotFirst && binding.basis === 'catch-up');
    const filed = materialized(binding.sourceDir, item.location, item.filename);
    requireInput(hash((await readOnce(filed, item.filingStamp)).bytes) === (item.originalHash ?? item.hash), 'Filing differs from archive.');
  }
  let prepared;
  const checked=performance.now();
  record?.('verify',checked-read);
  try {
    prepared = store ? await store.get(item, () => renderSurrogate(bytes)) : await renderSurrogate(bytes);
    record?.('jpeg',performance.now()-checked);
  } catch (err) {
    if (failures && binding && !item.preparedHash && !item.priorPreparation &&
        /\.jpe?g$/i.test(item.filename) && !err.code && brokenJPEG.test(err.message)) {
      const repeat = await renderSurrogate(bytes).then(() => null, e => e);
      if (repeat && !repeat.code && repeat.message === err.message) {
        failures.push({ id: item.id, reason: err.message });
        return null;
      }
    }
    requireInput(false, 'Image preparation failed for photo ID ' + item.id + '. Preserve the original for review.');
  }
  const rendered = hash(prepared);
  if (binding && !item.preparedHash) {
    if (item.priorPreparation)
      requireInput(rendered === item.priorPreparation.hash && prepared.length === item.priorPreparation.bytes,
        'The saved preparation differs from the archive.');
    Object.assign(item, { preparedHash: rendered, preparedBytes: prepared.length });
  }
  requireInput(rendered === item.preparedHash && prepared.length === item.preparedBytes);
  return { ...item, dataUrl: 'data:image/jpeg;base64,' + prepared.toString('base64') };
}

// A cheap edition check per dispatch. The group's image bytes get a full
// read in prepareItem, including a check of the actual resulting JPEG.
export async function verifyEdition(inv, items = []) {
  if (inv.basis === 'catch-up')
    requireInput(isDeepStrictEqual(inv.history, await predecessor(inv)), 'Predecessor changed after handoff.');
  for (const item of items) await checkLocation(inv, item);
  const paths = await resolveInput(inv);
  requireInput(
    isDeepStrictEqual(paths, {
      archiveDir: inv.archiveDir,
      sourceDir: inv.sourceDir,
      priorArchiveDirs: inv.priorArchiveDirs,
    })
  );
  requireInput(inv.membership === (await directoryGeneration(paths.archiveDir)));
  requireInput(isDeepStrictEqual(inv.settings, surrogateSettings()));
  const binding = await peopleBinding(inv);
  requireInput(
    Object.entries(binding).every(([k, v]) => inv[k] === v),
    'People edition changed.'
  );
  for (const { dir, ok, manifest } of inv.editions) {
    requireInput(isDeepStrictEqual(await marker(dir), { ok, manifest }));
  }
}

// At resume and before sealing, recheck the complete membership and generation
// of each file without rendering the whole selection a second time.
export async function checkInventory(inv) {
  await verifyEdition(inv);
  const { names, editions, excludedAsides, locations } =
    inv.basis === 'catch-up' ? await inspectPartial(inv) : await inspectLevel(inv);
  requireInput(
    inv.items.length === names.length &&
      inv.excludedAsides === excludedAsides &&
      isDeepStrictEqual(inv.editions, editions)
  );
  await bounded(inv.items, 8, null, null, async (item, i) => {
    requireInput(
      item.filename === names[i] &&
        item.path === path.join(inv.archiveDir, names[i]) &&
        (!locations || locations.get(item.filename) === item.location)
    );
    await checkLocation(inv, item);
  });
}
