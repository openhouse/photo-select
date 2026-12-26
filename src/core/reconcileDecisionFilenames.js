const SEMANTIC_TIMESTAMP = /^(\d{8}T\d{6})(\d+)Z(.*)$/;
const CAMERA_TIMESTAMP = /^(?<day>\d{8})T(?:[01]\d|2[0-3])[0-5]\d[0-5]\d(?<fraction>\d{6})Z-(?<suffix>[A-Z_]{4}\d{4}\.jpg)$/;

// Require nine independent exact positions in the original request order.
// Neither a lone missing name nor position alone establishes image identity.
function cameraTimeRepair(decisions, allowed) {
  if (allowed.length !== 10 || decisions.length !== 10 || new Set(allowed).size !== 10) {
    return null;
  }
  let index = -1;
  for (const [i, row] of decisions.entries()) {
    if (
      typeof allowed[i] !== "string" || typeof row?.filename !== "string" ||
      !["keep", "aside"].includes(row.decision) || typeof row.reason !== "string"
    ) return null;
    if (row.filename === allowed[i]) continue;
    if (index !== -1) return null;
    index = i;
  }
  if (index === -1) return null;

  const returned = decisions[index].filename;
  const canonical = allowed[index];
  const actual = returned.match(CAMERA_TIMESTAMP)?.groups;
  const expected = canonical.match(CAMERA_TIMESTAMP)?.groups;
  if (!actual || !expected || actual.day !== expected.day ||
      actual.fraction !== expected.fraction || actual.suffix !== expected.suffix) return null;
  const day = expected.day.replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3");
  const date = new Date(day);
  if (Number.isNaN(date.valueOf()) || !date.toISOString().startsWith(day)) return null;
  if (allowed.some((name, i) => i !== index && name.endsWith(expected.suffix))) return null;
  return { index, returned, canonical };
}

function isTrailingZeroExpansion(returnedName, canonicalName) {
  const returned = returnedName.match(SEMANTIC_TIMESTAMP);
  const canonical = canonicalName.match(SEMANTIC_TIMESTAMP);
  if (!returned || !canonical) return false;

  const [, returnedSecond, returnedFraction, returnedSuffix] = returned;
  const [, canonicalSecond, canonicalFraction, canonicalSuffix] = canonical;
  if (returnedSecond !== canonicalSecond || returnedSuffix !== canonicalSuffix) {
    return false;
  }
  if (
    returnedFraction.length <= canonicalFraction.length ||
    !returnedFraction.startsWith(canonicalFraction)
  ) {
    return false;
  }
  return /^0+$/.test(returnedFraction.slice(canonicalFraction.length));
}

function parseJsonReply(rawReply) {
  const original = String(rawReply);
  const trimmed = original.trim();
  const fenced = trimmed.match(/^```(\w*)\n([\s\S]*?)\n```$/);
  const jsonText = fenced ? fenced[2] : trimmed;
  try {
    return {
      value: JSON.parse(jsonText),
      serialize(value) {
        const json = JSON.stringify(value);
        return fenced ? `\`\`\`${fenced[1]}\n${json}\n\`\`\`` : json;
      },
    };
  } catch {
    return null;
  }
}

export function reconcileDecisionFilenames(rawReply, allowedFilenames, { repairCameraTime = false } = {}) {
  const parsed = parseJsonReply(rawReply);
  if (!parsed || !Array.isArray(parsed.value?.decisions)) {
    return { reply: rawReply, repairs: [] };
  }

  const allowed = [...new Set(allowedFilenames.map(String))];
  const allowedSet = new Set(allowed);
  const repairs = [];
  const decisions = parsed.value.decisions.map((decision) => {
    if (!decision || typeof decision !== "object") return decision;
    const returned = String(decision.filename || "").trim();
    if (!returned || allowedSet.has(returned)) return decision;

    const matches = allowed.filter((canonical) =>
      isTrailingZeroExpansion(returned, canonical)
    );
    if (matches.length !== 1) return decision;

    const canonical = matches[0];
    repairs.push({ returned, canonical });
    return { ...decision, filename: canonical };
  });

  if (!repairs.length) {
    if (repairCameraTime !== true) return { reply: rawReply, repairs };
    const repair = cameraTimeRepair(decisions, allowedFilenames);
    if (!repair) return { reply: rawReply, repairs };
    const { index, returned, canonical } = repair;
    decisions[index] = { ...decisions[index], filename: canonical };
    repairs.push({ returned, canonical });
  }
  return {
    reply: parsed.serialize({ ...parsed.value, decisions }),
    repairs,
  };
}
