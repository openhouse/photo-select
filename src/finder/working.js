// RFC 0026. Independent physical copies. Never write to the source or overwrite a working file.
import fs, { constants as C } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import { check, digest } from '../core/anthropic.js';
import { exclusive, folder, readSafe, put } from '../pair/journal.js';
import { destination } from '../study/store.js';
import { cloneForHistoricalRead, renameExclusive } from '../storage/native.js';

const stat = (file) => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
const stamp = (s) => {
  check(s?.isFile() && s.nlink === 1n, 'Missing, linked or substituted working photograph.');
  return [s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs].join(':');
};
export const generation = (file) => stamp(stat(file));
const dirIdentity = (file) => {
  const s = stat(file);
  check(
    s?.isDirectory() &&
      s.uid === BigInt(process.getuid()) &&
      !(s.mode & 0o077n) &&
      fs.realpathSync(file) === file,
    'Unsafe physical level.'
  );
  return [s.dev, s.ino].join(':');
};
const leaf = (level) => '_level-' + String(level).padStart(3, '0');
function verified(file, item, expected) {
  const current = generation(file);
  if (expected === current) return current;
  const fd = fs.openSync(file, C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK);
  try {
    check(
      current === stamp(fs.fstatSync(fd, { bigint: true })) &&
        digest(fs.readFileSync(fd)) === item.hash &&
        generation(file) === current,
      'Changed working photograph. Preserve edits separately.'
    );
  } finally {
    fs.closeSync(fd);
  }
  return current;
}

function independent(item, dir, dirFd) {
  const target = path.join(dir, item.filename);
  if (stat(target)) return verified(target, item);
  const fd = fs.openSync(item.path, C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK);
  try {
    const s = fs.fstatSync(fd, { bigint: true });
    check(stamp(s) === item.stamp, 'Changed source.');
    if (process.platform === 'darwin') cloneForHistoricalRead(fd, dirFd, item.filename);
    else fs.copyFileSync(item.path, target, C.COPYFILE_EXCL | C.COPYFILE_FICLONE);
    const t = stat(target);
    check(
      s.size === t?.size && stamp(s) === generation(item.path) && (s.ino !== t.ino || s.dev !== t.dev),
      'Invalid independent photograph.'
    );
    return process.platform === 'darwin' ? stamp(t) : verified(target, item);
  } finally {
    fs.closeSync(fd);
  }
}

function reserve(dir, plan) {
  const s = fs.statfsSync(dir);
  check(s.bavail * s.bsize > (plan.policy.reserveBytes ?? 1024 ** 3), 'Working tree disk reserve reached.');
}
const safeName = (x) =>
  x.filename === path.basename(x.filename) &&
  x.id === digest(x.filename) &&
  /^[0-9a-f]{64}$/.test(x.hash) &&
  !['.', '..'].includes(x.filename);
const checkpoint = (dir, index) => path.join(dir, 'block-' + index + '.json');
const blockSize = 512;
const dirOpen = (dir) => fs.openSync(dir, C.O_RDONLY | C.O_DIRECTORY | C.O_NOFOLLOW);
function identity(output, id, level) {
  return { id, level, root: dirIdentity(output), archive: dirIdentity(path.join(output, leaf(level))) };
}

// Optional local-only warm-up under its own lock. All remote work stays in the
// normal paired runner. A crash within a block requires checking only that block.
export async function stageInputs({ plan, id, output, progress, signal }) {
  const { items, level, dir, archiveDir } = plan.inv;
  check(destination(output, [dir, plan.root], !stat(output)) === output, 'Use an absolute working root.');
  return exclusive(output, async () => {
    const meta = path.join(output, '.pair-working');
    if (!stat(meta))
      check(
        fs.readdirSync(output).every((n) => n === '.DS_Store'),
        'Use a new working root.'
      );
    folder(output, '.pair-working');
    check(!stat(path.join(meta, 'active.json')), 'Working tree already active. Use pair resume.');
    const archive = folder(output, leaf(level)),
      binding = identity(output, id, level);
    put(path.join(meta, 'root.json'), binding);
    const fd = dirOpen(archive),
      src = dirOpen(output);
    try {
      for (let i = 0; i < items.length; i += blockSize) {
        check(!signal?.aborted, 'Staging interrupted.');
        check(digest(identity(output, id, level)) === digest(binding), 'Working root changed.');
        reserve(output, plan);
        const file = checkpoint(meta, i),
          saved = stat(file) && readSafe(file);
        const entries = items.slice(i, i + blockSize).map((x, k) => {
          check(
            safeName(x) && x.path === path.join(archiveDir, x.filename) && generation(x.path) === x.stamp,
            'Changed archive input.'
          );
          const a = path.join(archive, x.filename),
            b = path.join(output, x.filename);
          if (saved) {
            const row = saved.entries[k];
            check(
              row[0] === x.id && row[1] === generation(a) && row[2] === generation(b),
              'Changed staged photograph.'
            );
            return row;
          }
          const proof = independent(x, archive, fd);
          return [x.id, proof, independent({ ...x, path: a, stamp: proof }, output, src)];
        });
        put(file, { id, entries });
        progress?.({ staged: i + entries.length, total: items.length });
        await setImmediate();
      }
      put(path.join(meta, 'ready.json'), { ...binding, total: items.length });
    } finally {
      fs.closeSync(fd);
      fs.closeSync(src);
    }
  });
}

export async function withWorkingRoot({ plan, id, workingRoot: output, progress, signal }, run) {
  const meta = path.join(output, '.pair-working');
  if (!stat(path.join(meta, 'ready.json'))) await stageInputs({ plan, id, output, progress, signal });
  check(destination(output, [plan.inv.dir, plan.root]) === output, 'Noncanonical working root.');
  return exclusive(output, async () => {
    const binding = identity(output, id, plan.inv.level);
    dirIdentity(meta);
    put(path.join(meta, 'root.json'), binding);
    put(path.join(meta, 'ready.json'), { ...binding, total: plan.inv.items.length });
    put(path.join(meta, 'active.json'), binding);
    return run();
  });
}

function exact(dir, names) {
  const expected = new Set(names);
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    if (f.name === '.DS_Store' && f.isFile()) continue;
    check(f.isFile() && expected.delete(f.name), 'Unexpected entry in a completed selection.');
  }
  check(!expected.size, 'Missing filed photographs.');
}

function syncFolder(dir) {
  const fd = dirOpen(dir);
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

// Private stage and receipts are published exclusively. A process death during
// a write leaves only a uniquely named partial, never a partial working photo.
async function publish(dir, target, data) {
  const tmp = path.join(dir, '.partial-' + randomUUID());
  fs.writeFileSync(tmp, data, { flag: 'wx', mode: 0o600, flush: true });
  await renameExclusive(tmp, target);
  syncFolder(dir);
}

// Called only under withWorkingRoot's writer lock. The immutable staging block
// still describes the original. Record both file identities before either move.
// A completed transaction follows its filing receipt into subsequent rounds.
async function installReviewCopy(item, meta, layout, closed, guard) {
  const { reviewCopy: copy, ...original } = item;
  const file = original.path, source = path.dirname(file);
  const frozen = stat(copy.path);
  check(
    /^[0-9a-f]{64}$/.test(copy.hash) && copy.hash !== item.hash &&
      frozen?.isFile() && frozen.uid === BigInt(process.getuid()) && !(frozen.mode & 0o077n) &&
      fs.realpathSync(copy.path) === copy.path && !copy.path.startsWith(source + path.sep),
    'Unsafe frozen review copy.'
  );
  const frozenStamp = verified(copy.path, copy);
  guard();
  const metadata = dirIdentity(meta);
  const root = folder(meta, 'review-copies'), dir = folder(root, item.id);
  syncFolder(meta);
  syncFolder(root);
  const parked = path.join(dir, 'original.jpg'), stage = path.join(dir, 'candidate');
  const ready = path.join(dir, 'ready.json'), active = path.join(dir, 'active.json');
  const archive = path.join(source, leaf(layout.level), item.filename);
  const identity = dirIdentity(dir);
  const binding = digest({
    layout, id: item.id, originalHash: item.hash, original: item.stamp,
    backup: item.archiveStamp, copy, frozenStamp, metadata, dir: identity,
  });
  const validate = () => {
    guard();
    check(
      dirIdentity(meta) === metadata && dirIdentity(dir) === identity &&
        generation(archive) === item.archiveStamp && fs.realpathSync(copy.path) === copy.path &&
        generation(copy.path) === frozenStamp,
      'Review copy or archive changed.'
    );
  };
  validate();
  check(!closed || stat(active), 'Missing filed review copy receipt.');
  if (!stat(ready)) {
    check(!stat(parked) && !stat(active) && generation(file) === item.stamp, 'Unexpected working original.');
    verified(file, item);
    if (!stat(stage)) {
      const fd = fs.openSync(copy.path, C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK);
      try {
        check(stamp(fs.fstatSync(fd, { bigint: true })) === frozenStamp, 'Changed frozen file.');
        const bytes = fs.readFileSync(fd);
        check(digest(bytes) === copy.hash, 'Changed review copy.');
        await publish(dir, stage, bytes);
      } finally {
        fs.closeSync(fd);
      }
    }
    validate();
    await publish(dir, ready, JSON.stringify({ binding, stage: verified(stage, copy) }));
  }
  const record = readSafe(ready);
  check(record.binding === binding, 'Changed review copy binding.');
  if (!stat(active)) {
    validate();
    if (!stat(parked)) {
      check(generation(file) === item.stamp && generation(stage) === record.stage, 'Changed staged pair.');
      await renameExclusive(file, parked);
    }
    validate();
    const old = verified(parked, original);
    check(sameCopy(item.stamp, old), 'Changed parked original.');
    if (stat(stage)) {
      check(generation(stage) === record.stage, 'Changed staged review copy.');
      await renameExclusive(stage, file);
    }
    validate();
    const current = verified(file, copy);
    check(sameCopy(record.stage, current), 'Changed published review copy.');
    syncFolder(source);
    syncFolder(dir);
    await publish(dir, active, JSON.stringify({ binding: digest(record), old, current }));
  }
  const receipt = readSafe(active);
  check(
    receipt.binding === digest(record) && sameCopy(record.stage, receipt.current) &&
      sameCopy(item.stamp, receipt.old) && !stat(stage),
    'Conflicting review copy receipt.'
  );
  if (stat(file)) check(generation(file) === receipt.current, 'Changed working review copy.');
  else if (!closed) {
    const filed = ['_keep', '_aside'].map(d => path.join(source, d, item.filename)).filter(f => stat(f));
    check(filed.length === 1 && sameCopy(receipt.current, verified(filed[0], copy)),
      'Missing or substituted review copy.');
  } // A sealed parent replays its move receipt even after a child has moved the keeper.
  const checkParked = () => {
    validate();
    check(generation(parked) === receipt.old, 'Parked original changed.');
  };
  checkParked();
  return {
    working: { ...original, hash: copy.hash, originalHash: item.hash, stamp: receipt.current },
    checkParked,
  };
}

// Before every request verify the physical copy, immutable backup and original
// inventory separately. Reopening a completed parent does not recreate keepers
// that have already moved through its child.
export async function workingLevel(ctx, source, base, extra, previousKeeps, closed) {
  const { plan, id, level, dir } = ctx;
  const first = level === plan.inv.level;
  const archive = path.join(source, leaf(level));
  const meta = first ? path.join(source, '.pair-working') : path.join(dir, 'working-inputs');
  if (!first && !closed) {
    folder(source, leaf(level));
    folder(dir, 'working-inputs');
  }
  dirIdentity(meta);
  const binding = identity(source, id, level);
  const keep = folder(source, '_keep'),
    aside = folder(source, '_aside');
  const layout = { ...binding, keep: dirIdentity(keep), aside: dirIdentity(aside) };
  put(path.join(dir, 'layout.json'), layout);
  const moves = folder(dir, 'moves');
  const guard = () => {
    check(
      layout.root === dirIdentity(source) &&
        layout.archive === dirIdentity(archive) &&
        layout.keep === dirIdentity(keep) &&
        layout.aside === dirIdentity(aside),
      'Working directory changed.'
    );
  };
  const map = new Map(),
    kept = new Map(),
    filed = new Map();
  function register(item, proof, current) {
    const backup = path.join(archive, item.filename);
    const file = path.join(source, item.filename);
    check(safeName(item) && !map.has(item.id) && generation(backup) === proof, 'Altered working archive.');
    map.set(item.id, { ...item, path: file, stamp: current, archiveStamp: proof });
  }
  const archiveFd = dirOpen(archive);
  try {
    for (let i = 0; i < base.length; i += blockSize) {
      guard();
      const file = checkpoint(meta, i);
      const prior = stat(file) && readSafe(file);
      check(prior || (!first && !closed), 'Missing archive checkpoint.');
      const entries = base.slice(i, i + blockSize).map((item, k) => {
        const name = item.filename;
        check(safeName(item), 'Unexpected filename.');
        const local = path.join(source, name);
        let row = prior?.entries[k];
        if (!prior) {
          const original = previousKeeps.get(item.id);
          check(generation(local) === original, 'A keeper changed before the next round.');
          const backup = independent({ ...item, path: local, stamp: original }, archive, archiveFd);
          row = [item.id, backup, original];
        }
        check(
          row?.[0] === item.id && (first || previousKeeps.get(item.id) === row[2]),
          'Wrong child membership.'
        );
        register(item, row[1], row[2]);
        return row;
      });
      put(file, { id, entries });
      if (i % 8192 === 0) ctx.progress?.({ level, archived: i + entries.length, total: base.length });
      await setImmediate();
    }
  } finally {
    fs.closeSync(archiveFd);
  }
  const reviews = new Map();
  for (const item of map.values()) {
    if (!item.reviewCopy) continue;
    check(first, 'Review copy belongs to the first working level.');
    reserve(source, plan);
    const { working, checkParked } = await installReviewCopy(item, meta, layout, closed, guard);
    map.set(item.id, working);
    reviews.set(item.id, checkParked);
  }
  for (const item of extra.items) register(item, item.archiveStamp, item.stamp);
  function verify(ids) {
    guard();
    reserve(source, plan);
    for (const key of ids) {
      const x = map.get(key);
      reviews.get(key)?.();
      check(
        x && generation(x.path) === x.stamp && generation(path.join(archive, x.filename)) === x.archiveStamp,
        'Working photograph or backup changed.'
      );
    }
  }
  async function fileGroup(index, joined) {
    guard();
    const { both, luna, meta, neither } = joined.buckets;
    const rows = [];
    const receipt = path.join(moves, index + '.json');
    const saved = stat(receipt) && readSafe(receipt);
    check(!closed || saved, 'Missing completed group filing.');
    for (const [bucket, keys] of [
      [keep, [...both, ...luna, ...meta]],
      [aside, neither],
    ]) {
      for (const key of keys) {
        const item = map.get(key),
          file = item.path;
        const target = path.join(bucket, item.filename);
        check(!filed.has(key), 'Repeated working decision.');
        let proof;
        if (saved) {
          proof = saved.entries[rows.length][1];
          check(
            !stat(file) &&
              ((closed && bucket === keep && stat(path.join(keep, leaf(level + 1)))) ||
                generation(target) === proof),
            'Changed filed photograph.'
          );
        } else {
          const recovering = !stat(file);
          if (!recovering) {
            verify([key]);
            await renameExclusive(file, target);
          }
          const moved = recovering ? verified(target, item) : generation(target);
          // Only the original inode can bridge a crash between rename and receipt.
          check(!stat(file) && sameCopy(item.stamp, moved), 'Substituted destination.');
          proof = moved;
        }
        if (bucket === keep) kept.set(key, proof);
        filed.set(key, { target, proof });
        rows.push([key, proof]);
      }
    }
    put(receipt, { id, vote: digest(joined), entries: rows });
  }
  function finish(pending) {
    guard();
    const names = [...map.values()].map((x) => x.filename);
    exact(archive, [...names, ...pending.map((x) => x.filename)]);
    check(filed.size === map.size && !pending.length, 'Incomplete physical filing.');
    const children = new Set(['_keep', '_aside', leaf(level), '.DS_Store']);
    if (first) children.add('.pair-working');
    check(
      fs.readdirSync(source).every((n) => children.has(n)),
      'Unfiled entries remain in the current directory.'
    );
    const descended =
      closed && kept.size > 0 && kept.size < map.size && stat(path.join(keep, leaf(level + 1)));
    const expected = { keep: [], aside: [] };
    for (const [key, x] of map) {
      const { target, proof } = filed.get(key);
      reviews.get(key)?.();
      check(generation(path.join(archive, x.filename)) === x.archiveStamp, 'Archive changed before close.');
      if (!descended || !kept.has(key))
        check(generation(target) === proof, 'Incomplete filing before close.');
      expected[kept.has(key) ? 'keep' : 'aside'].push(x.filename);
    }
    exact(aside, expected.aside);
    if (!descended) exact(keep, expected.keep);
    return kept;
  }
  return { source, map, keep, verify, fileGroup, finish, guard };
}

function sameCopy(old, next) {
  const prev = old.split(':'),
    now = next.split(':');
  return [0, 1, 2, 4].every((i) => prev[i] === now[i]);
}
