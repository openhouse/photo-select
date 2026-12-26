import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import path from "node:path";
import os from "node:os";
import * as fs from "node:fs/promises";

async function createTmpDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), "ps-fsx-"));
}

describe("cloneIfMissing", () => {
  let tmpDir;

  beforeEach(async () => {
    tmpDir = await createTmpDir();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.resetModules();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("clones when destination is absent", async () => {
    const { cloneIfMissing } = await import("../src/fsx.js");
    const src = path.join(tmpDir, "a.txt");
    const dest = path.join(tmpDir, "b.txt");
    await fs.writeFile(src, "alpha");
    const result = await cloneIfMissing(src, dest);
    expect(["cloned", "copied"]).toContain(result.status);
    expect(await fs.readFile(dest, "utf8")).toBe("alpha");
  });

  it("skips when the destination matches the source", async () => {
    const { cloneIfMissing } = await import("../src/fsx.js");
    const src = path.join(tmpDir, "c.txt");
    const dest = path.join(tmpDir, "d.txt");
    await fs.writeFile(src, "alpha");
    await cloneIfMissing(src, dest);
    const result = await cloneIfMissing(src, dest);
    expect(result.status).toBe("skipped");
  });

  it("refreshes when the source changes", async () => {
    const { cloneIfMissing } = await import("../src/fsx.js");
    const src = path.join(tmpDir, "e.txt");
    const dest = path.join(tmpDir, "f.txt");
    await fs.writeFile(src, "alpha");
    await cloneIfMissing(src, dest);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await fs.writeFile(src, "beta-extended");
    await expect(cloneIfMissing(src, dest)).rejects.toMatchObject({code:"ERENDITIONCONFLICT"});
    const result = await cloneIfMissing(src, dest, {refresh:true});
    expect(result.status).toBe("updated");
    expect(await fs.readFile(dest, "utf8")).toBe("beta-extended");
  });

  it("falls back to copy when clone is not supported", async () => {
    const { cloneIfMissing } = await import("../src/fsx.js");
    const src = path.join(tmpDir, "g.txt");
    const dest = path.join(tmpDir, "h.txt");
    await fs.writeFile(src, "gamma");
    const clone = async () => { throw Object.assign(new Error("unsupported"), {code:"ENOTSUP"}); };
    const result = await cloneIfMissing(src, dest, {clone, policy:"allow-copy"});
    expect(result.status).toBe("copied");
    expect(result.receipt.reason).toBe("ENOTSUP");
    expect(await fs.readFile(dest, "utf8")).toBe("gamma");
  });
});
