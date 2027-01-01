// Local recovery, after strict paired validation. Never edit, replace or resend
// the evidence. The caller binds the original raw digest, request and meter.
import { possibleOriginal } from './pairLabels.js';
import { isDeepStrictEqual } from 'node:util';
import { check, digest, normalize } from './anthropic.js';
import { credentialLike } from './githubBridge.js';
import { PAIR_PROFILE, readEnvelope, readWire } from './pairWire.js';

const text = (s) => typeof s === 'string' && s.trim();
const alias = 'decisions ordinarily';

// JSON.parse keeps the last occurrence of a duplicate key. Count lexical
// member names (including escaped forms) against the parsed object tree.
function parse(text) {
  let members = 0;
  const value = JSON.parse(text, (_, v) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) members += Object.keys(v).length;
    return v;
  });
  for (const token of text.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?/g)) if (token[1]) members--;
  check(members === 0 && !credentialLike(value), 'Ambiguous or unsafe reply.');
  return value;
}

// Only the observed camera convention qualifies. This is evidence that an
// extra row is redundant, never a means of identifying a missing vote.
function cameraKey(filename) {
  const match = /^(\d{8})T(?:[01]\d|2[0-3])[0-5]\d[0-5]\d\d{6}Z-(DSCF\d{4}\.jpg)$/.exec(filename);
  return match && match[1] + '-' + match[2];
}

function heldPanel(wire, raw) {
  try {
    readWire(wire, raw);
    return null; // Never reinterpret an already valid result.
  } catch (error) {
    if (error.code !== 'INVALID_REPLY' || !error.meter) return null;
  }

  try {
    const { files, role, roster } = wire;
    const profile = PAIR_PROFILE[role];
    if (wire.nativeReceipt || wire.model_sha256 !== digest(profile.model) ||
        wire.reserveMicros !== profile.reserveMicros || !/^[0-9a-f]{64}$/.test(wire.requestHash) ||
        (wire.request !== undefined && digest(wire.request) !== wire.requestHash) ||
        !Array.isArray(files) || !files.length || !files.every(text) || new Set(files).size !== files.length ||
        !isDeepStrictEqual(wire.filenameHashes, files.map(digest)) ||
        !Array.isArray(roster) || !roster.length || !roster.every(text)) return null;

    const { msg, meter } = readEnvelope(wire, raw);
    normalize(msg, { probe: true }); // Complete, unrefused single text block.
    const value = parse(msg.content.find(b => b.type === 'text').text);
    return { msg, meter, value };
  } catch {
    return null;
  }
}

// Extra checks for new decisions only. Keep historical receipt replay
// unchanged. A text answer cannot have a zero output count or a failed part.
export function consistentCompletion(wire, raw) {
  const luna = wire?.role === 'luna';
  const parts = luna ? raw?.output : raw?.choices;
  const count = luna ? raw?.usage?.output_tokens : raw?.usage?.completion_tokens;
  const complete = x => x && !x.refusal && (x.status === undefined || x.status === 'completed');
  return Number.isSafeInteger(count) && count > 0 && complete(raw) &&
    !raw.incomplete_details && Array.isArray(parts) && parts.every(complete);
}

// Plain JSON.parse can silently make an ambiguous reply look valid. Run
// this only on a new successful strict read, leaving old receipts replayable.
export function unambiguousPanel(wire, raw) {
  if (!consistentCompletion(wire, raw)) return false;
  try {
    const { msg } = readEnvelope(wire, raw);
    parse(msg.content.find(b => b.type === 'text').text);
    return true;
  } catch {
    return false;
  }
}

// Parse repair is separate. A paid ballot retry needs a safe, completed,
// metered panel with a defect in the votes for these exact files. Unknown
// names (including all three spelling repairs) stay out of this path.
export function retryableBallot(wire, raw) {
  if (!consistentCompletion(wire, raw)) return false;
  const held = heldPanel(wire, raw);
  if (!held || salvagePanel(wire, held)) return false;
  const { value } = held;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const key = Object.hasOwn(value, alias) ? alias : 'decisions';
  if (Object.keys(value).some(k => k !== 'minutes' && k !== key)) return false;
  if (!Object.hasOwn(value, key)) return Array.isArray(value.minutes);
  return Array.isArray(value[key]) && value[key].every(row =>
    wire.files.includes(row?.filename) &&
    Object.keys(row).every(k => ['filename', 'decision', 'reason'].includes(k)));
}

export function salvage(wire, raw) {
  return salvagePanel(wire, heldPanel(wire, raw));
}

function salvagePanel(wire, held) {
  if (!held) return null;
  try {
    const { files, roster } = wire;
    const { value, meter } = held;
    const key = Object.hasOwn(value, alias) ? alias : 'decisions';
    if (Object.keys(value).some(k => k !== 'minutes' && k !== key) || !Array.isArray(value[key])) return null;

    if (wire.canonicalFilenames && value[key].length !== files.length) return null;
    const votes = new Map(), warnings = [];
    if (key === alias) warnings.push('alternate decision label');
    const expected = new Set(files);
    let extra;
    for (const entry of value[key]) {
      const { filename, decision, reason } = entry;
      if (!text(filename) || !['keep', 'aside'].includes(decision) || !text(reason) ||
          Object.keys(entry).length !== 3) return null;
      if (!expected.has(filename)) {
        if (extra) return null;
        extra = entry;
        continue;
      }
      if (votes.has(filename)) {
        if (wire.labels || !isDeepStrictEqual(votes.get(filename), entry)) return null;
        warnings.push('identical repeat');
      } else votes.set(filename, entry);
    }
    if (votes.size !== files.length) return null;
    if (extra) {
      const camera = cameraKey(extra.filename);
      if (wire.labels || !camera || value[key].length !== files.length + 1) return null;
      const matches = files.filter(name => cameraKey(name) === camera);
      if (matches.length !== 1 || votes.get(matches[0]).decision !== extra.decision) return null;
      warnings.push('discarded redundant camera row');
    }

    // Keep names verbatim. Blank display fields flag missing parts without
    // inventing a turn, a speaker or a question. Full source remains on disk.
    const minutes = [];
    if (!Array.isArray(value.minutes) || !value.minutes.length) warnings.push('missing dialogue');
    else for (const turn of value.minutes) {
      const speaker = typeof turn?.speaker === 'string' ? turn.speaker : '';
      const line = typeof turn?.text === 'string' ? turn.text : '';
      if (!text(speaker) || !text(line) || Object.keys(turn).length !== 2) warnings.push('malformed turn');
      if (speaker && !roster.includes(speaker)) warnings.push('unverified speaker');
      if (speaker || line) minutes.push({ speaker, text: line });
    }
    if (minutes.length && !/[?？]$/.test(minutes.at(-1).text.trim())) warnings.push('missing closing question');
    if (!warnings.length) return null;
    return { decisions: [...votes.values()], minutes, warning: [...new Set(warnings)].join(', '), meter };
  } catch {
    return null;
  }
}

// A single separately approved interpretation. Global inventory uniqueness
// and the original attempt's identity are checked by the recovery coordinator.
export const UUID_WARNING = 'restored shortened UUID filename';
export const SECOND_ID_WARNING = 'restored second 11-digit image ID';
export const PADDING_WARNING = 'removed three trailing timestamp zeros';
const timestamp = /^\d{4}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3])[0-5]\d[0-5]\d\d{6}Z-/;
const numberedUUID = /^([0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12})-\d{3}-[0-9A-F]{16}\.jpg$/;
const twoIDs = /^([a-z0-9][a-z0-9-]*_(\d{11})_o)_\d{11}_o\.jpg$/;

// Retain the original entry point so ordinary recovery stays unchanged.
export function recoverUUID(wire, raw) {
  if (wire.canonicalFilenames) return null;
  const held = heldPanel(wire, raw);
  if (!held) return null;
  try {
    const { files, roster } = wire;
    const { value, msg, meter } = held;
    const { decisions, minutes } = value;
    if (files.length !== 10 || !Array.isArray(decisions) || decisions.length !== 10 ||
        !Array.isArray(minutes) || !minutes.every(m => text(m?.speaker)) ||
        Object.keys(value).length !== 2) return null;

    const missing = files.filter(f => !decisions.some(d => d.filename === f));
    if (missing.length !== 1) return null;
    const [full] = missing;
    const prefix = timestamp.exec(full)?.[0];
    if (!prefix) return null;
    const source = full.slice(prefix.length);
    let observed, correction;
    if (/^(?:IMG_|DSCF)\d{4}\.jpg$/.test(source)) {
      observed = prefix.replace('Z-', '000Z-') + source;
      if (files.includes(observed)) return null;
      correction = PADDING_WARNING;
    } else {
      const uuid = numberedUUID.exec(source);
      const match = uuid ?? twoIDs.exec(source);
      if (!match) return null;
      const identifier = uuid ? match[1] : match[2];
      if (files.some(f => f !== full && f.toUpperCase().includes(identifier))) return null;
      observed = prefix + match[1] + '.jpg';
      correction = uuid ? UUID_WARNING : SECOND_ID_WARNING;
    }
    // Validate all ten votes against one possible spelling. This rejects
    // omissions, extra keys and duplicates without rewriting raw JSON.
    const labels = minutes.map(m => m.speaker);
    normalize(msg, {
      phase: 'triage',
      files: files.map(f => f === full ? observed : f),
      curators: labels,
    });
    const warning = correction + (labels.some(s => !roster.includes(s)) ? ', unverified speaker' : '');
    return { ...meter, minutes, warning, restoredFilename: full,
      decisions: decisions.map(d => d.filename === observed ? { ...d, filename: full } : d) };
  } catch {
    return null;
  }
}

// Recheck the intact message against the spelling it actually returned. Only
// the private coordinator may authorize this interpretation across attempts.
export function damagedLabel(wire, raw) {
  if (wire.labels || wire.canonicalFilenames || wire.files.length !== 10 || !consistentCompletion(wire, raw)) return null;
  const held = heldPanel(wire, raw);
  if (!held) return null;
  try {
    const { value: { decisions, minutes }, msg, meter } = held;
    const unexpected = decisions.filter(d => !wire.files.includes(d.filename));
    const missing = wire.files.filter(f => !decisions.some(d => d.filename === f));
    if (unexpected.length !== 1 || missing.length !== 1 || !minutes.every(m => text(m.speaker))) return null;
    const [target] = missing, [{filename: observed, decision}] = unexpected;
    if (!possibleOriginal(target, observed) ||
        wire.files.filter(f => possibleOriginal(f, observed)).length !== 1) return null;
    const slot = decisions.indexOf(unexpected[0]);
    normalize(msg, { phase: 'triage', curators: minutes.map(m => m.speaker),
      files: wire.files.map(f => f === target ? observed : f) });
    const warning = 'corroborated legacy filename' +
      (minutes.some(m => !wire.roster.includes(m.speaker)) ? ', unverified speaker' : '');
    return { ...meter, minutes, warning, correction: { target, observed, slot, decision },
      decisions: decisions.map((d,i) => i === slot ? {...d, filename:target} : d) };
  } catch { return null; }
}
