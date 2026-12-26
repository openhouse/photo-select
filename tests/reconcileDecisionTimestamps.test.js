import { describe, expect, it } from "vitest";
import { reconcileDecisionFilenames } from "../src/core/reconcileDecisionFilenames.js";
import { verifyDecisions } from "../src/providers/openaiQueue.js";

const canonical = "20240430T102034000000Z-TEST1004.jpg";
const returned = "20240430T174510000000Z-TEST1004.jpg";
const reviewed = { repairCameraTime: true };

function fixture() {
  const allowed = Array.from({ length: 10 }, (_, i) =>
    `20240430T10203${i}000000Z-TEST100${i}.jpg`
  );
  const decisions = allowed.map((filename, i) => ({
    filename: i === 4 ? returned : filename,
    decision: i === 4 ? "keep" : "aside",
    reason: i === 4 ? `Keep the frame labeled ${returned}` : "Repeated view",
  }));
  const minutes = [{ speaker: "Editor", text: "Which frame follows?" }];
  return { allowed, decisions, minutes };
}

describe("one mistyped camera clock time in a complete ordered batch", () => {
  it("holds the raw receipt unless camera time repair is explicitly enabled", () => {
    const { allowed, decisions, minutes } = fixture();
    const raw = JSON.stringify({ minutes, decisions }, null, 2);
    expect(reconcileDecisionFilenames(raw, allowed)).toEqual({ reply: raw, repairs: [] });
    expect(() => verifyDecisions({ used: allowed, completedResult: { raw } }, false))
      .toThrow(expect.objectContaining({ code: "INVALID_DECISIONS" }));
  });

  it("repairs only the filename in a copy that passes both queue validators", () => {
    const { allowed, decisions, minutes } = fixture();
    const raw = JSON.stringify({ minutes, decisions }, null, 2);
    const { reply, repairs } = reconcileDecisionFilenames(raw, allowed, reviewed);
    expect(repairs).toEqual([{ returned, canonical }]);
    const expected = structuredClone(decisions);
    expected[4].filename = canonical;
    expect(JSON.parse(reply)).toEqual({ minutes, decisions: expected });
    expect(reconcileDecisionFilenames(reply, allowed, reviewed)).toEqual({ reply, repairs: [] });
    const handle = { used: allowed, completedResult: { raw: reply } };
    verifyDecisions(handle, false);
    verifyDecisions(handle, true);
  });

  it("accepts exact filenames in any order without changing a valid receipt", () => {
    const { allowed, decisions, minutes } = fixture();
    decisions[4].filename = canonical;
    const raw = JSON.stringify({ minutes, decisions: decisions.reverse() }, null, 2);
    expect(reconcileDecisionFilenames(raw, allowed, reviewed)).toEqual({ reply: raw, repairs: [] });
    verifyDecisions({ used: allowed, completedResult: { raw } }, true);
  });

  it.each([
    ["another incorrect time", (rows) => { rows[1].filename = "20240430T173000000000Z-TEST1001.jpg"; }],
    ["reordered exact rows", (rows) => { [rows[0], rows[2]] = [rows[2], rows[0]]; }],
    ["a missing row", (rows) => { rows.pop(); }],
    ["an extra row", (rows) => { rows.push(rows[0]); }],
    ["a repeated filename", (rows) => { rows[4].filename = rows[0].filename; }],
    ["a changed decision", (rows) => { rows[4].decision = "unknown"; }],
    ["a missing reason", (rows) => { delete rows[1].reason; }],
    ["a coerced filename", (rows) => { rows[4].filename = [returned]; }],
    ["whitespace in another name", (rows) => { rows[2].filename += " "; }],
    ["a different date", (rows) => { rows[4].filename = "20240501T174510000000Z-TEST1004.jpg"; }],
    ["an impossible date", (rows, allowed) => {
      allowed[4] = "20240431T102034000000Z-TEST1004.jpg";
      rows[4].filename = "20240431T174510000000Z-TEST1004.jpg";
    }],
    ["an invalid time", (rows) => { rows[4].filename = "20240430T246000000000Z-TEST1004.jpg"; }],
    ["a changed fraction", (rows) => { rows[4].filename = "20240430T174510001000Z-TEST1004.jpg"; }],
    ["a changed suffix", (rows) => { rows[4].filename = "20240430T174510000000Z-TEST9999.jpg"; }],
    ["a case change", (rows) => { rows[4].filename = "20240430T174510000000Z-test1004.jpg"; }],
    ["an ambiguous suffix", (rows, allowed) => {
      rows[1].filename = allowed[1] = "20240429T173000000000Z-TEST1004.jpg";
    }],
    ["duplicate request names", (rows, allowed) => { rows[1].filename = allowed[1] = allowed[0]; }],
    ["an arbitrary descriptive suffix", (rows, allowed) => {
      allowed[4] = "20240430T102034000000Z-view.jpg";
      rows[4].filename = "20240430T174510000000Z-view.jpg";
    }],
    ["a partial batch", (rows, allowed) => { rows.pop(); allowed.pop(); }],
  ])("leaves raw bytes unchanged for %s", (_, alter) => {
    const { allowed, decisions, minutes } = fixture();
    alter(decisions, allowed);
    const raw = JSON.stringify({ minutes, decisions }, null, 2);
    expect(reconcileDecisionFilenames(raw, allowed, reviewed)).toEqual({ reply: raw, repairs: [] });
    expect(() => verifyDecisions({ used: allowed, completedResult: { raw } }, false))
      .toThrow(expect.objectContaining({ code: "INVALID_DECISIONS" }));
  });

  it("never stacks a clock correction on the existing trailing-zero repair", () => {
    const { allowed, decisions, minutes } = fixture();
    decisions[0].filename = "20240430T102030000000000Z-TEST1000.jpg";
    const raw = JSON.stringify({ minutes, decisions });
    const { repairs } = reconcileDecisionFilenames(raw, allowed, reviewed);
    expect(repairs).toEqual([{ returned: decisions[0].filename, canonical: allowed[0] }]);
    expect(() => verifyDecisions({ used: allowed, completedResult: { raw } }, false))
      .toThrow(expect.objectContaining({ code: "INVALID_DECISIONS" }));
  });
});
