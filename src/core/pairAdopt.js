// RFC 0024. A closed handoff binds a complete partition including the asides.
// No filesystem paths, rosters or message text appear in the public diagnostic.
import { sha256 } from './knowledgeLive.js';
import { isDigest } from './peopleSnapshot.js';

export const format = 'photo-select/luna-max-flex/1';
export function hold(reason) {
  return Object.assign(Error('Luna adoption held. ' + reason), { code: 'LUNA_ADOPTION_HELD', safe: true });
}
export function requireProof(ok, reason = 'Incomplete Luna evidence.') {
  if (!ok) throw hold(reason);
}

function partition(groups, expected, multipleTails, reserved) {
  const ids = new Set(),
    replies = new Set(),
    requests = new Set(),
    paths = new Set();
  requireProof(Array.isArray(groups));
  for (const [i, g] of groups.entries()) {
    requireProof(
      Array.isArray(g?.ids) &&
        g.ids.length > 0 &&
        g.ids.length <= 10 &&
        (multipleTails || i === groups.length - 1 || g.ids.length === 10),
      'Unexpected Luna peer group or short tail.'
    );
    for (const id of g.ids) {
      requireProof(expected.has(id) && !ids.has(id), 'Changed or duplicate Luna group membership.');
      ids.add(id);
    }
    requireProof(
      isDigest(g.requestHash) &&
        isDigest(g.rawHash) &&
        typeof g.rawPath === 'string' &&
        /^replies\/[a-f0-9]{64}\.json$/.test(g.rawPath) &&
        typeof g.repair === 'boolean' &&
        (reserved ? Number.isSafeInteger(g.knownMicros) && g.knownMicros > 0 &&
          g.spentMicros === undefined : Number.isSafeInteger(g.spentMicros) && g.spentMicros > 0)
    );
    requireProof(
      !replies.has(g.rawHash) && !paths.has(g.rawPath) && !requests.has(g.requestHash),
      'A receipt cannot cover two groups.'
    );
    replies.add(g.rawHash);
    requests.add(g.requestHash);
    paths.add(g.rawPath);
  }
  requireProof(ids.size === expected.size, 'Missing original peers or asides.');
}

// Bind by stable source ID. Sorting is for verification only. The order inside
// each group is itself evidence and must remain unchanged.
export function sealLuna({ level, items, groups, peopleEdition, version = 1, billing }) {
  requireProof(
    Number.isSafeInteger(level) &&
      level >= 1 &&
      Array.isArray(items) &&
      typeof peopleEdition === 'string' &&
      peopleEdition.length > 0
  );
  const expected = new Set(),
    names = new Set();
  const evidence = items.map(({ id, filename, hash, preparedHash, people }) => {
    requireProof(
      typeof id === 'string' &&
        id &&
        !expected.has(id) &&
        typeof filename === 'string' &&
        filename &&
        !names.has(filename) &&
        isDigest(hash) &&
        isDigest(preparedHash) &&
        Array.isArray(people) &&
        people.every((p) => typeof p === 'string'),
      'Invalid archive inventory.'
    );
    expected.add(id);
    names.add(filename);
    return sha256([id, filename, hash, preparedHash, people]);
  });
  if (billing) requireProof(version === 2 && billing.level === level && billing.version === 1);
  partition(groups, expected, version === 2, !!billing);
  const record = {
    ...(billing && {billing:sha256(billing)}),
    format: billing ? 'photo-select/luna-max-flex/3' : version === 2 ? 'photo-select/luna-max-flex/2' : format,
    level,
    inventory: sha256(evidence.sort()),
    peopleEdition,
    photos: items.length,
    groups: groups.map(({ ids, requestHash, rawHash, rawPath, repair, spentMicros, knownMicros }) => ({
      ids,
      requestHash,
      rawHash,
      rawPath,
      repair,
      ...(billing ? {knownMicros} : {spentMicros}),
    })),
  };
  return { ...record, digest: sha256(record) };
}

export function checkSeal(seal, { level, items, peopleEdition }) {
  const rebuilt = sealLuna({ level, items, peopleEdition, groups: seal?.groups });
  requireProof(sha256(seal) === sha256(rebuilt), 'Level, people edition or Luna proof has changed.');
  return rebuilt.groups;
}
