// A new arrival can extend one open level only. No source inventory, paid
// group, frozen roster, or original order file is ever rewritten here.
import fs, { constants as C } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { SUPPORTED_EXTENSIONS } from '../config.js';
import { check, digest } from '../core/anthropic.js';
import { plainFilenames } from '../core/pairLabels.js';
import { makeGroups, roles } from '../core/pairedPlan.js';
import { assertDistinct, isDigest } from '../core/peopleSnapshot.js';
import { renderSurrogate } from '../imagePreprocessor.js';
import { labelPolicy } from '../selectionPeople.js';
import { readPeopleSnapshot } from '../peopleSnapshot.js';
import { buildGroup } from '../pair/plan.js';
import { folder, put, readSafe } from '../pair/journal.js';
import { publishNew } from '../storage/native.js';

function stamp(s) {
  check(s.isFile() && s.nlink === 1n, 'Expected a regular single-link intake photograph.');
  return [s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs].join(':');
}
const generation = (file) => stamp(fs.lstatSync(file, { bigint: true }));

function stable(file) {
  const fd = fs.openSync(file, C.O_RDONLY | C.O_NONBLOCK | C.O_NOFOLLOW);
  try {
    const before = stamp(fs.fstatSync(fd, { bigint: true }));
    const bytes = fs.readFileSync(fd);
    check(generation(file) === before, 'Wait for the late photograph to finish copying.');
    return { bytes, stamp: before };
  } finally {
    fs.closeSync(fd);
  }
}

async function archiveLate(source, archive, filename, policy) {
  const file = path.join(source, filename);
  const backup = path.join(archive, filename);
  const exists = fs.lstatSync(backup, { throwIfNoEntry: false });
  if (!exists) {
    const { bavail, bsize } = fs.statfsSync(archive);
    check(
      bavail * bsize > (policy.reserveBytes ?? 67108864) + fs.lstatSync(file).size,
      'Intake disk reserve reached.'
    );
  }
  const { bytes, stamp } = stable(file);
  const hash = digest(bytes);
  // A crash after publication can leave an independent copy awaiting its receipt.
  if (!exists) {
    const stage = path.join(archive, '.partial-' + randomUUID());
    fs.writeFileSync(stage, bytes, { flag: 'wx', mode: 0o600, flush: true });
    check(generation(file) === stamp, 'Intake copy changed before publication. Inspect the private stage.');
    await publishNew(stage, backup);
    const fd = fs.openSync(archive, C.O_DIRECTORY | C.O_RDONLY | C.O_NOFOLLOW);
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  }
  const verified = stable(backup);
  check(
    verified.stamp !== stamp && digest(verified.bytes) === hash && generation(file) === stamp,
    'Conflicting late photograph or backup. Preserve both for review.'
  );
  const item = {
    late: true,
    id: digest(filename),
    filename,
    path: file,
    hash,
    stamp,
    archiveStamp: verified.stamp,
  };
  // Damaged media stays in the working directory and archive, without a request.
  const prepared = await renderSurrogate(bytes).catch(() => null);
  if (prepared) Object.assign(item, { preparedHash: digest(prepared), preparedBytes: prepared.length });
  return item;
}

async function addPeople(items, inv, peopleFile) {
  if (inv.noPeople) {
    for (const x of items) x.people = [];
    return;
  }
  const labels = await labelPolicy(inv.policyPath);
  const snapshot = await readPeopleSnapshot(path.resolve(peopleFile || inv.peopleFile));
  check(
    labels.policy === inv.peoplePolicy && snapshot.policy === labels.policy,
    'Intake people policy changed.'
  );
  const names = new Set(snapshot.names());
  for (const item of items) {
    if (item.people || !names.has(item.filename)) continue;
    const row = snapshot.get(item.filename);
    const identity = typeof row.identity === 'string' ? row.identity : row.identity.sha256;
    check(identity === item.hash, 'Intake people evidence does not match the photograph.');
    item.people = labels.apply(row.people);
    item.peopleEdition = snapshot.digest;
  }
}

// Called serially by the paired coordinator under the workspace and tree locks.
// Supply only the base items for this level. Replay returns all approved additions
// in append order, including ones already moved by the coordinator.
export async function scanIntake({ ctx, source, items, approve, peopleFile, discover = true }) {
  const {
    j,
    dir,
    id,
    level,
    plan: { inv, policy },
  } = ctx;
  const key = 'working-intake-' + level;
  const manifest = (hash) => path.join(dir, 'intake-' + hash + '.json');
  const active = [];
  const groups = [];
  const archive = path.join(source, '_level-' + String(level).padStart(3, '0'));
  const copying = [];
  let pending = [],
    proposed = null,
    previous = null,
    sequence = 0;
  let row;
  while ((row = j.get(key + '-' + sequence))) {
    check(isDigest(row.hash), 'Invalid intake reference.');
    const record = readSafe(manifest(row.hash));
    check(
      record.id === id &&
        record.level === level &&
        record.source === source &&
        record.previous === previous &&
        digest(record) === row.hash,
      'Changed intake manifest.'
    );
    previous = row.hash;
    sequence++;
    if (record.approved) {
      check(
        record.approved === record.previous && digest(pending) === digest(record.items),
        'Mismatched intake approval.'
      );
      active.push(...record.items);
      groups.push(...record.groups);
      pending = [];
      proposed = null;
    } else {
      pending = record.items;
      proposed = record.proposed;
    }
  }
  const publish = (change) => {
    const record = { id, level, source, previous, ...change };
    const hash = digest(record);
    put(manifest(hash), record);
    j.set(key + '-' + sequence++, { hash });
    previous = hash;
  };
  if (sequence || discover) {
    check(
      fs.realpathSync(source) === source && fs.lstatSync(source).isDirectory(),
      'Unsafe late intake directory.'
    );
    folder(source, path.basename(archive));
  }
  for (const x of [...active, ...pending])
    check(generation(path.join(archive, x.filename)) === x.archiveStamp, 'Late backup changed.');
  for (const x of pending) check(generation(x.path) === x.stamp, 'Pending photograph changed.');

  if (discover) {
    const known = new Set([...items, ...active, ...pending].map((x) => x.filename));
    const arrivals = fs
      .readdirSync(source, { withFileTypes: true })
      .filter((entry) => {
        if (!SUPPORTED_EXTENSIONS.includes(path.extname(entry.name).toLowerCase())) return false;
        check(entry.isFile(), 'Unsafe file in working level.');
        return !known.has(entry.name);
      })
      .map((entry) => entry.name)
      .sort();
    if (arrivals.length) {
      // Do not reuse an ID already assigned to an aside in a previous round.
      const prior = new Set(known);
      for (const x of ctx.map?.values() ?? []) prior.add(x.filename);
      assertDistinct([...prior, ...arrivals]);
    }
    const before = digest(pending);
    // One quiet window per discovery wave, never one wait per photograph.
    // Stamps are checked again around the read, backup, and admission.
    const stamps = arrivals.map((name) => generation(path.join(source, name)));
    if (arrivals.length) await delay(250);
    for (const [i, name] of arrivals.entries()) {
      const file = path.join(source, name);
      const current = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
      if (!current || !current.size || stamp(current) !== stamps[i]) {
        copying.push({ id: digest(name), filename: name, path: file, late: true, copying: true });
        continue;
      }
      pending.push(await archiveLate(source, archive, name, policy));
    }
    if (arrivals.length > copying.length || (peopleFile && pending.some((x) => !x.people))) {
      await addPeople(pending, inv, peopleFile);
      if (digest(pending) !== before) {
        proposed = pending.every((x) => x.people && x.preparedHash)
          ? makeGroups(pending, policy, level)
          : null;
        publish({ items: pending, proposed });
      }
    }
    if (
      !copying.length &&
      pending.length &&
      approve === previous &&
      pending.every((x) => x.people && x.preparedHash)
    ) {
      const extra = makeGroups(pending, policy, level);
      check(digest(extra) === digest(proposed), 'Intake order or roster changed.');
      const map = new Map(pending.map((x) => [x.id, x]));
      for (const g of extra) {
        Object.assign(g, plainFilenames);
        const wires = await buildGroup(g, map, ctx.text);
        g.late = true;
        g.hashes = roles.map((r) => wires[r].requestHash);
      }
      publish({ items: pending, groups: extra, approved: previous });
      groups.push(...extra);
      active.push(...pending);
      pending = [];
    }
  }
  const missingPeople = pending.filter((x) => !x.people).length;
  const damaged = pending.filter((x) => !x.preparedHash).length;
  const hold = !copying.length && pending.length && !missingPeople && !damaged ? previous : null;
  return {
    items: active,
    groups,
    pending: pending.concat(copying),
    hold,
    missingPeople,
    damaged,
    copying: copying.length,
  };
}
