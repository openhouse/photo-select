import { expect, it } from 'vitest';
import { digest } from '../src/core/anthropic.js';
import { recoverUUID, recoveredReply, readReceipt } from '../src/core/pairReceipt.js';
import { PAIR_PROFILE, readWire } from '../src/core/pairWire.js';
import { reply } from './helpers/pairReply.js';

const uuid = 'AB123456-AAAA-BBBB-CCCC-FF123ABCDEF0';
const stem = '20260428T174234123456Z-' + uuid;
const full = stem + '-123-123456789ABCDEF0.jpg';
const short = stem + '.jpg';
const files = [full, ...Array.from({ length: 9 }, (_, i) => 'photo-' + i + '.jpg')];
const decisions = files.map((filename, i) => ({
  filename: i ? filename : short, decision: i % 3 ? 'aside' : 'keep', reason: 'Keep punctuation and ' + short,
})).reverse();
const minutes = [{ speaker: 'A', text: 'Look again?' }];
const value = { minutes, decisions };
const makeWire = (names = files, role = 'luna') => ({
  role, files: names, roster: ['A'], filenameHashes: names.map(digest),
  model_sha256: digest(PAIR_PROFILE[role].model), reserveMicros: PAIR_PROFILE[role].reserveMicros,
  requestHash: digest('request'),
});
const response = (body = value, role = 'luna') => reply(
  role === 'luna', files, typeof body === 'string' ? body : JSON.stringify(body)
).json();
const vote = index => decisions[index];
const alter = (index, fields) => decisions.map((d, i) => i === index ? { ...d, ...fields } : d);

it.each(['luna', 'meta'])('recovers only an explicitly selected %s receipt, preserving source and meter', async role => {
  const wire = makeWire(files, role);
  const raw = await response(value, role);
  const original = structuredClone({ wire, raw });
  const result = recoverUUID(wire, raw);
  expect(result.warning).toBe('restored shortened UUID filename');
  expect(result.decisions).toStrictEqual(alter(9, { filename: full }));
  expect(result.minutes).toStrictEqual(minutes);
  const { warning, restoredFilename, minutes: turns, decisions: rows, ...meter } = result;
  expect(restoredFilename).toBe(full);
  expect(meter.costMicros).toBeGreaterThan(0);
  expect(() => readWire(wire, raw)).toThrow(expect.objectContaining({ code: 'INVALID_REPLY', meter }));
  expect(recoveredReply(wire, raw)).toBeNull();
  expect(readReceipt(wire, raw, { recovery: warning })).toStrictEqual(result);
  for (const receipt of [{}, { recovery: 'identical repeat' }, { recovery: warning + ', unverified speaker' }])
    expect(() => readReceipt(wire, raw, receipt)).toThrow();
  expect({ wire, raw }).toEqual(original);
});

it('keeps unverified speaker labels visible without inventing or renaming anyone', async () => {
  const wire = makeWire();
  const turns = [{ speaker: 'Voice', text: 'What follows?' }];
  const raw = await response({ minutes: turns, decisions });
  const result = recoverUUID(wire, raw);
  expect(result.minutes).toEqual(turns);
  expect(result.warning).toBe('restored shortened UUID filename, unverified speaker');
  expect(readReceipt(wire, raw, { recovery: result.warning })).toEqual(result);
  expect(() => readReceipt(wire, raw, { recovery: 'restored shortened UUID filename' })).toThrow();
});

it('rejects every changed prefix, malformed suffix, case change or second occurrence of the UUID', async () => {
  const wire = makeWire();
  const raw = await response();
  for (const name of [
    full.replace('-123-', '-12-'), full.replace('-123-', '-1234-'), full.replace('ABCDEF0.jpg', 'ABCDE.jpg'),
    full.replace('ABCDEF0.jpg', 'ABCDEF00.jpg'), full.replace('ABCDEF0.jpg', 'ABCDEFX.jpg'),
    full.replace('ABCDEF0.jpg', 'abcdef0.jpg'), full.replace('174234', '184234'), full.replace('AB12', 'AB13'),
    full.replace('.jpg', '.jpeg'), 'folder/' + full,
  ]) expect(recoverUUID(makeWire([name, ...files.slice(1)]), raw)).toBeNull();
  for (const name of [
    short.toLowerCase(), short.replace('.jpg', '.JPG'), short.replace('T', '-'), short.replace('Z', ''),
    short.replace('174234', '254234'), short.replace('AB12', 'AB1'), short.replace('AB12', 'AB123'),
    short.replace('AAAA', 'AAAQ'), short.replace('-BBBB-', 'BBBB-'), short + '\n', 'other/' + short,
  ]) {
    const requested = name.replace('.jpg', '-123-123456789ABCDEF0.jpg');
    expect(recoverUUID(makeWire([requested, ...files.slice(1)]), await response({
      minutes, decisions: alter(9, { filename: name }),
    }))).toBeNull();
  }
  for (const sibling of [short, full.replace('2026', '2025'), full.replace('-123-', '-324-'), uuid.toLowerCase()+'.jpg']) {
    const names = [full, sibling, ...files.slice(2)];
    const body = { minutes, decisions: alter(8, { filename: sibling }) };
    expect(recoverUUID(makeWire(names), await response(body))).toBeNull();
  }
  expect(recoverUUID(wire, await response({minutes, decisions:alter(9, { filename: full })}))).toBeNull();
});

it('insists on ten votes, nine exact, and zero other repairs', async () => {
  const wire = makeWire();
  for (const body of [
    { minutes, decisions: decisions.slice(1) },
    { minutes, decisions: [...decisions, vote(1)] },
    { minutes, decisions: alter(0, { filename: vote(2).filename }) },
    { minutes, decisions: alter(0, { filename: 'unrelated.jpg' }) },
    { minutes, decisions: alter(9, { decision: 'yes' }) },
    { minutes, decisions: alter(1, { reason: '' }) },
    { minutes, decisions: alter(9, { extra: true }) },
    { minutes: [{ speaker: 'A', text: 'Ok?', extra: 1 }], decisions },
    { minutes, 'decisions ordinarily': decisions }, { ...value, foo: 1 }, { decisions },
    JSON.stringify(value).replace('"keep"', '"aside","decis\\u0069on":"keep"'),
    JSON.stringify(value).replace('"minutes":', '"minutes":[],"minutes":'), '{',
  ]) expect(recoverUUID(wire, await response(body))).toBeNull();
  const shorter = [full, ...files.slice(1, 9)];
  expect(recoverUUID(makeWire(shorter), await response({ minutes, decisions: decisions.slice(1) }))).toBeNull();
});

it('rejects unmetered or unsafe replies and changed evidence', async () => {
  const wire = makeWire(), raw = await response();
  for (const patch of [
    { usage: {} }, { model: 'other' }, { id: '' }, { status: 'incomplete' }, { service_tier: 'default' },
    { output: [...raw.output, { type: 'function_call' }] },
  ]) expect(recoverUUID(wire, { ...raw, ...patch })).toBeNull();
  for (const patch of [
    { request: {} }, { requestHash: '' }, { model_sha256: digest('wrong') }, { nativeReceipt: {} },
    { files: files.slice().reverse() }, { filenameHashes: [] }, { reserveMicros: 1 },
  ]) expect(recoverUUID({ ...wire, ...patch }, raw)).toBeNull();
  expect(recoverUUID(wire, await response({ minutes, decisions: alter(0, { reason: 'sk-' + 'x'.repeat(38) }) }))).toBeNull();
});

const parade = '20170520T183456000000Z-sample-collection-dance-parade_12345678901_o';
const second = '20170520T185813000000Z-dance-parade---sample-collection_28901234567_o';

it.each([parade, second])('permits an explicit second ID recovery for %s', async base => {
  const name = base + '_98765432109_o.jpg';
  const wire = makeWire([name, ...files.slice(1)]);
  const turns = base === parade ? minutes : [{ speaker: 'Guest', text: 'Another frame?' }];
  const raw = await response({ minutes: turns, decisions: alter(9, { filename: base + '.jpg' }) });
  const original = structuredClone({ wire, raw });
  const result = recoverUUID(wire, raw);
  const expected = 'restored second 11-digit image ID' + (base === parade ? '' : ', unverified speaker');
  expect(result).toMatchObject({ restoredFilename: name, warning: expected, minutes: turns,
    decisions: alter(9, { filename: name }) });
  expect(recoveredReply(wire, raw)).toBeNull();
  const receipt = { recovery: expected };
  expect(readReceipt(wire, raw, receipt)).toStrictEqual(result);
  expect(receipt).toStrictEqual({ recovery: expected });
  for (const recovery of ['restored shortened UUID filename', 'restored second 11-digit image ID extra'])
    expect(() => readReceipt(wire, raw, { recovery })).toThrow();
  expect({ wire, raw }).toEqual(original);
});

it('requires the exact timestamp, slug, first ID, and one omitted 11-digit suffix', async () => {
  const name = parade + '_98765432109_o.jpg';
  const wire = makeWire([name, ...files.slice(1)]);
  for (const shorter of [
    parade.replace('183456', '183455'), parade.replace('dance', 'Dance'), parade.replace('dance-', 'dance--'),
    parade.replace('12345678901', '12345678902'), parade.replace('_o', '_O'), parade + '_98765',
    parade.replace('12345678901', '98765432109'),
  ]) expect(recoverUUID(wire, await response({ minutes, decisions: alter(9, { filename: shorter + '.jpg' }) }))).toBeNull();
  const raw = await response({ minutes, decisions: alter(9, { filename: parade + '.jpg' }) });
  for (const suffix of ['_9876543210_o', '_987654321098_o', '_9876543210X_o', '_98765432109_O', '_98765432109_o_11223344556_o'])
    expect(recoverUUID(makeWire([parade + suffix + '.jpg', ...files.slice(1)]), raw)).toBeNull();
  for (const base of [
    parade.replace('12345678901', '1234567890'), parade.replace('12345678901', '123456789012'),
    parade.replace('183456', '243456'), parade.replace('dance', 'folder/dance'), parade.replace('_o', '_x'),
  ]) expect(recoverUUID(makeWire([base + '_98765432109_o.jpg', ...files.slice(1)]),
    await response({ minutes, decisions: alter(9, { filename: base + '.jpg' }) }))).toBeNull();
});

it('requires a unique first ID anywhere in the wire, including a distinct timestamp or title', async () => {
  const fullName = parade + '_98765432109_o.jpg';
  for (const other of [parade + '.jpg', parade + '_11223344556_o.jpg',
    '20230101T000000000000Z-another-event_12345678901_o.jpg']) {
    const wire = makeWire([fullName, other, ...files.slice(2)]);
    const votes = alter(9, { filename: parade + '.jpg' });
    votes[8] = { ...votes[8], filename: other };
    expect(recoverUUID(wire, await response({ minutes, decisions: votes }))).toBeNull();
  }
});

const instant = '20260428T173501128000Z-';

it.each(['IMG_1234.jpg', 'DSCF4321.jpg'])('accepts only an explicit zero-padded timestamp repair on %s', async camera => {
  const filename = instant + camera;
  const wire = makeWire([filename, ...files.slice(1)]);
  const raw = await response({ minutes, decisions: alter(9, { filename: filename.replace('Z-', '000Z-') }) });
  const original = structuredClone({ wire, raw });
  const vote = recoverUUID(wire, raw);
  const warning = 'removed three trailing timestamp zeros';
  expect(vote).toMatchObject({ warning, restoredFilename: filename, minutes, decisions: alter(9, { filename }) });
  expect(recoveredReply(wire, raw)).toBeNull();
  expect(readReceipt(wire, raw, { recovery: warning })).toStrictEqual(vote);
  for (const receipt of [{}, { recovery: 'restored second 11-digit image ID' }, { recovery: 'restored shortened UUID filename' }])
    expect(() => readReceipt(wire, raw, receipt)).toThrow();
  expect({ wire, raw }).toEqual(original);
});

it('rejects other padding lengths, nonzero digits, changed timestamps, other camera names and ambiguous matches', async () => {
  const filename = instant + 'IMG_1234.jpg';
  const padded = filename.replace('Z-', '000Z-');
  const wire = makeWire([filename, ...files.slice(1)]);
  for (const other of [
    filename.replace('Z-', '00Z-'), filename.replace('Z-', '0000Z-'), filename.replace('Z-', '001Z-'),
    padded.replace('128000', '127000'), padded.replace('1234', '1235'), padded.replace('IMG_', 'DSCF'),
  ]) expect(recoverUUID(wire, await response({ minutes, decisions: alter(9, { filename: other }) }))).toBeNull();
  for (const name of ['IMG1234.jpg', 'IMG_12345.jpg', 'DSCF123.jpg', 'IMG_1234.JPG', 'img_1234.jpg', 'IMG_1234.jpeg',
    'DSCF_1234.jpg', 'other.jpg', 'folder/IMG_1234.jpg'].map(camera => instant + camera).concat([
    filename.replace('128000', '12800'), filename.replace('128000', '1280000'), filename.replace('173501', '253501'),
  ])) expect(recoverUUID(makeWire([name, ...files.slice(1)]), await response({
    minutes, decisions: alter(9, { filename: name.replace('Z-', '000Z-') }),
  }))).toBeNull();
  const votes = alter(9, { filename: padded });
  votes[8] = { ...votes[8], filename: padded };
  expect(recoverUUID(makeWire([filename, padded, ...files.slice(2)]), await response({ minutes, decisions: votes }))).toBeNull();
});
