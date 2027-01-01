import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";

vi.hoisted(() => {
  process.env.OPENAI_API_KEY = "test";
});

vi.mock("../src/chatClient.js", async () => {
  const actual = await vi.importActual("../src/chatClient.js");
  return {
    ...actual,
    chatCompletion: vi.fn(),
    getPeople: vi.fn().mockResolvedValue([]),
    prefetchPeople: vi.fn().mockResolvedValue({ mode: "bulk", names: 0 }),
  };
});

import { chatCompletion, getPeople, prefetchPeople } from "../src/chatClient.js";
import { triageDirectory } from "../src/orchestrator.js";

let tmpDir;
let promptFile;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ps-test-"));
  await fs.writeFile(path.join(tmpDir, "1.jpg"), "a");
  await fs.writeFile(path.join(tmpDir, "2.jpg"), "b");
  promptFile = path.join(tmpDir, "prompt.txt");
  await fs.writeFile(promptFile, "prompt");
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe("triageDirectory", () => {
  it("prefetches level metadata before the first paid request", async () => {
    chatCompletion.mockResolvedValueOnce(
      JSON.stringify({ keep: ["1.jpg"], aside: ["2.jpg"] })
    );
    await triageDirectory({
      dir: tmpDir,
      promptPath: promptFile,
      model: "test-model",
      recurse: false,
    });

    expect(prefetchPeople).toHaveBeenCalledTimes(1);
    expect(prefetchPeople.mock.invocationCallOrder[0]).toBeLessThan(
      chatCompletion.mock.invocationCallOrder[0]
    );
  });

  it("moves files into keep and aside", async () => {
    chatCompletion.mockResolvedValueOnce(
      JSON.stringify({ keep: ["1.jpg"], aside: ["2.jpg"] })
    );
    await triageDirectory({
      dir: tmpDir,
      promptPath: promptFile,
      model: "test-model",
      recurse: false,
    });
    const keepPath = path.join(tmpDir, "_keep", "1.jpg");
    const asidePath = path.join(tmpDir, "_aside", "2.jpg");
    await expect(fs.stat(keepPath)).resolves.toBeTruthy();
    await expect(fs.stat(asidePath)).resolves.toBeTruthy();
    const level = path.join(tmpDir, "_level-001", "1.jpg");
    await expect(fs.stat(level)).resolves.toBeTruthy();
  });

  it("recurses into keep directory", async () => {
    chatCompletion
      .mockResolvedValueOnce(JSON.stringify({ keep: ["1.jpg"], aside: ["2.jpg"] }))
      .mockResolvedValueOnce(JSON.stringify({ keep: [], aside: ["1.jpg"] }));
    await triageDirectory({
      dir: tmpDir,
      promptPath: promptFile,
      model: "test-model",
      recurse: true,
    });
    expect(chatCompletion).toHaveBeenCalledTimes(2);
    const aside2 = path.join(tmpDir, "_keep", "_aside", "1.jpg");
    await expect(fs.stat(aside2)).resolves.toBeTruthy();
    const level2 = path.join(tmpDir, "_keep", "_level-002", "1.jpg");
    await expect(fs.stat(level2)).resolves.toBeTruthy();
  });

  it("stops when all images at the completed level are kept", async () => {
    chatCompletion.mockResolvedValueOnce(
      JSON.stringify({ keep: ["1.jpg", "2.jpg"], aside: [] })
    );
    await triageDirectory({
      dir: tmpDir,
      promptPath: promptFile,
      model: "test-model",
      recurse: true,
    });
    expect(chatCompletion).toHaveBeenCalledTimes(1);
    await expect(fs.stat(path.join(tmpDir, "_keep", "1.jpg"))).resolves.toBeTruthy();
    await expect(fs.stat(path.join(tmpDir, "_keep", "2.jpg"))).resolves.toBeTruthy();
  });

  it("stops when all images at the completed level are set aside", async () => {
    chatCompletion.mockResolvedValueOnce(
      JSON.stringify({ keep: [], aside: ["1.jpg", "2.jpg"] })
    );

    await triageDirectory({
      dir: tmpDir,
      promptPath: promptFile,
      model: "test-model",
      recurse: true,
    });

    expect(chatCompletion).toHaveBeenCalledTimes(1);
    await expect(fs.stat(path.join(tmpDir, "_aside", "1.jpg"))).resolves.toBeTruthy();
    await expect(fs.stat(path.join(tmpDir, "_aside", "2.jpg"))).resolves.toBeTruthy();
  });

  it("completes a target-sized level after continuing past unanimous keep", async () => {
    await fs.writeFile(path.join(tmpDir, "3.jpg"), "c");
    let completedLevels = 0;
    chatCompletion.mockImplementation(async ({ images }) => {
      const names = images.map((file) => path.basename(file)).sort();
      completedLevels += 1;
      if (completedLevels === 1) {
        return JSON.stringify({ keep: names, aside: [] });
      }
      if (completedLevels === 2) {
        return JSON.stringify({ keep: names.slice(0, 2), aside: names.slice(2) });
      }
      return JSON.stringify({ keep: names, aside: [] });
    });

    await triageDirectory({
      dir: tmpDir,
      promptPath: promptFile,
      model: "test-model",
      recurse: true,
      targetLevelSize: 2,
    });

    expect(chatCompletion).toHaveBeenCalledTimes(3);
    const targetArchive = path.join(
      tmpDir,
      "_keep",
      "_keep",
      "_level-003"
    );
    const targetPhotos = (await fs.readdir(targetArchive)).filter((name) =>
      name.endsWith(".jpg")
    );
    expect(targetPhotos).toHaveLength(2);
    await expect(
      fs.stat(path.join(tmpDir, "_keep", "_keep", "_level-004"))
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("evaluates unanimity after the entire level, not after each batch", async () => {
    for (let i = 3; i <= 11; i++) {
      await fs.writeFile(path.join(tmpDir, `${i}.jpg`), String(i));
    }
    chatCompletion.mockImplementation(async ({ images }) =>
      JSON.stringify({
        keep: images.map((file) => path.basename(file)),
        aside: [],
      })
    );

    await triageDirectory({
      dir: tmpDir,
      promptPath: promptFile,
      model: "test-model",
      recurse: true,
      workers: 2,
    });

    expect(chatCompletion).toHaveBeenCalledTimes(2);
    expect((await fs.readdir(path.join(tmpDir, "_keep"))).filter(name => name.endsWith(".jpg"))).toHaveLength(11);
  });

  it("recurses when separately unanimous batches make a mixed level", async () => {
    for (let i = 3; i <= 11; i++) {
      await fs.writeFile(path.join(tmpDir, `${i}.jpg`), String(i));
    }
    let rootBatch = 0;
    chatCompletion.mockImplementation(async ({ images }) => {
      const names = images.map((file) => path.basename(file));
      if (images[0].startsWith(tmpDir + path.sep) && rootBatch++ === 0) {
        return JSON.stringify({ keep: names, aside: [] });
      }
      return JSON.stringify({ keep: [], aside: names });
    });

    await triageDirectory({
      dir: tmpDir,
      promptPath: promptFile,
      model: "test-model",
      recurse: true,
      workers: 1,
    });

    expect(chatCompletion).toHaveBeenCalledTimes(3);
    await expect(
      fs.stat(path.join(tmpDir, "_keep", "_aside"))
    ).resolves.toBeTruthy();
  });

  it("does not restart a previously completed unanimous-keep level", async () => {
    await fs.rm(path.join(tmpDir, "1.jpg"));
    await fs.rm(path.join(tmpDir, "2.jpg"));
    await fs.mkdir(path.join(tmpDir, "_keep"));
    await fs.writeFile(path.join(tmpDir, "_keep", "1.jpg"), "a");
    await fs.writeFile(path.join(tmpDir, "_keep", "2.jpg"), "b");

    await triageDirectory({
      dir: tmpDir,
      promptPath: promptFile,
      model: "test-model",
      recurse: true,
    });

    expect(chatCompletion).not.toHaveBeenCalled();
  });

  it("does not restart a previously completed unanimous-aside level", async () => {
    await fs.rm(path.join(tmpDir, "1.jpg"));
    await fs.rm(path.join(tmpDir, "2.jpg"));
    await fs.mkdir(path.join(tmpDir, "_aside"));
    await fs.writeFile(path.join(tmpDir, "_aside", "1.jpg"), "a");
    await fs.writeFile(path.join(tmpDir, "_aside", "2.jpg"), "b");

    await triageDirectory({
      dir: tmpDir,
      promptPath: promptFile,
      model: "test-model",
      recurse: true,
    });

    expect(chatCompletion).not.toHaveBeenCalled();
  });

  it("resumes into deepest _keep across completed mixed parent levels", async () => {
    await fs.rm(path.join(tmpDir, "1.jpg"));
    await fs.rm(path.join(tmpDir, "2.jpg"));
    const deep = path.join(tmpDir, "_keep", "_keep");
    await fs.mkdir(deep, { recursive: true });
    await fs.writeFile(path.join(deep, "1.jpg"), "a");
    await fs.writeFile(path.join(deep, "2.jpg"), "b");
    await fs.mkdir(path.join(tmpDir, "_aside"));
    await fs.writeFile(path.join(tmpDir, "_aside", "root-aside.jpg"), "aside");
    await fs.mkdir(path.join(tmpDir, "_keep", "_aside"));
    await fs.writeFile(
      path.join(tmpDir, "_keep", "_aside", "middle-aside.jpg"),
      "aside"
    );

    chatCompletion
      .mockResolvedValueOnce(
        JSON.stringify({ keep: ["1.jpg"], aside: ["2.jpg"] })
      )
      .mockResolvedValue(
        JSON.stringify({ keep: [], aside: ["1.jpg"] })
      );

    await triageDirectory({
      dir: tmpDir,
      promptPath: promptFile,
      model: "test-model",
      recurse: true,
    });

    await expect(
      fs.stat(path.join(deep, "_keep", "_aside", "1.jpg"))
    ).resolves.toBeTruthy();
    await expect(
      fs.stat(path.join(deep, "_aside", "2.jpg"))
    ).resolves.toBeTruthy();

    chatCompletion.mockReset();
  });

  it("processes batches in parallel", async () => {
    chatCompletion
      .mockResolvedValueOnce(JSON.stringify({ keep: ["1.jpg"], aside: [] }))
      .mockResolvedValueOnce(JSON.stringify({ keep: [], aside: ["2.jpg"] }));
    await triageDirectory({
      dir: tmpDir,
      promptPath: promptFile,
      model: "test-model",
      recurse: false,
      parallel: 2,
    });
    expect(chatCompletion).toHaveBeenCalledTimes(2);
    const keepPath = path.join(tmpDir, "_keep", "1.jpg");
    const asidePath = path.join(tmpDir, "_aside", "2.jpg");
    await expect(fs.stat(keepPath)).resolves.toBeTruthy();
    await expect(fs.stat(asidePath)).resolves.toBeTruthy();
  });

  it("processes batches with workers", async () => {
    chatCompletion
      .mockResolvedValueOnce(JSON.stringify({ keep: ["1.jpg"], aside: [] }))
      .mockResolvedValueOnce(JSON.stringify({ keep: [], aside: ["2.jpg"] }));
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await triageDirectory({
      dir: tmpDir,
      promptPath: promptFile,
      model: "test-model",
      recurse: false,
      workers: 2,
    });
    const etaLogs = logSpy.mock.calls.filter(([m]) =>
      m.includes("ETA to finish level")
    );
    expect(etaLogs.length).toBeGreaterThanOrEqual(2);
    expect(chatCompletion).toHaveBeenCalledTimes(2);
    const keepPath = path.join(tmpDir, "_keep", "1.jpg");
    const asidePath = path.join(tmpDir, "_aside", "2.jpg");
    await expect(fs.stat(keepPath)).resolves.toBeTruthy();
    await expect(fs.stat(asidePath)).resolves.toBeTruthy();
  });

  it("requeues unclassified images with workers", async () => {
    await fs.writeFile(path.join(tmpDir, "3.jpg"), "c");
    chatCompletion
      .mockResolvedValueOnce(JSON.stringify({ keep: ["1.jpg"], aside: [] }))
      .mockResolvedValueOnce(
        JSON.stringify({ keep: [], aside: ["2.jpg", "3.jpg"] })
      );
    await triageDirectory({
      dir: tmpDir,
      promptPath: promptFile,
      model: "test-model",
      recurse: false,
      workers: 2,
    });
    expect(chatCompletion).toHaveBeenCalledTimes(2);
    await expect(
      fs.stat(path.join(tmpDir, "_keep", "1.jpg"))
    ).resolves.toBeTruthy();
    await expect(
      fs.stat(path.join(tmpDir, "_aside", "2.jpg"))
    ).resolves.toBeTruthy();
    await expect(
      fs.stat(path.join(tmpDir, "_aside", "3.jpg"))
    ).resolves.toBeTruthy();
  });

  it("retries after chat errors", async () => {
    chatCompletion
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce(JSON.stringify({ keep: ["1.jpg"], aside: ["2.jpg"] }));
    await triageDirectory({
      dir: tmpDir,
      promptPath: promptFile,
      model: "test-model",
      recurse: false,
    });
    expect(chatCompletion).toHaveBeenCalledTimes(2);
    const keepPath = path.join(tmpDir, "_keep", "1.jpg");
    const asidePath = path.join(tmpDir, "_aside", "2.jpg");
    await expect(fs.stat(keepPath)).resolves.toBeTruthy();
    await expect(fs.stat(asidePath)).resolves.toBeTruthy();
  });

  it("saves prompts and responses when enabled", async () => {
    chatCompletion.mockResolvedValueOnce(
      JSON.stringify({ keep: ["1.jpg"], aside: ["2.jpg"] })
    );
    await triageDirectory({
      dir: tmpDir,
      promptPath: promptFile,
      model: "test-model",
      recurse: false,
      saveIo: true,
    });
    const levelDir = path.join(tmpDir, "_level-001");
    const prompts = await fs.readdir(path.join(levelDir, "_prompts"));
    const responses = await fs.readdir(path.join(levelDir, "_responses"));
    expect(prompts.length).toBe(1);
    expect(responses.length).toBe(1);
    const promptTxt = await fs.readFile(
      path.join(levelDir, "_prompts", prompts[0]),
      "utf8"
    );
    expect(promptTxt).toContain("prompt");
    const respTxt = await fs.readFile(
      path.join(levelDir, "_responses", responses[0]),
      "utf8"
    );
    expect(respTxt).toContain("1.jpg");
  });

  it("keeps repeated-person curators dynamic beyond the cache prefix", async () => {
    chatCompletion.mockResolvedValueOnce(
      JSON.stringify({ keep: ["1.jpg"], aside: ["2.jpg"] })
    );
    getPeople
      .mockResolvedValueOnce(["Alice", "Bob"])
      .mockResolvedValueOnce(["Alice"]);
    const context = "Stable exhibition brief. ".repeat(300);
    const contextPath = path.join(tmpDir, "brief.md");
    await fs.writeFile(contextPath, context);
    await fs.writeFile(promptFile, "{{context}}\nCurators: {{curators}}");
    await triageDirectory({
      dir: tmpDir,
      promptPath: promptFile,
      model: "gpt-5.6-terra",
      recurse: false,
      saveIo: true,
      curators: ["Bob"],
      contextPath,
    });
    const levelDir = path.join(tmpDir, "_level-001");
    const prompts = await fs.readdir(path.join(levelDir, "_prompts"));
    const promptTxt = await fs.readFile(
      path.join(levelDir, "_prompts", prompts[0]),
      "utf8"
    );
    expect(promptTxt).toContain("Curators: Bob, Alice");
    const request = chatCompletion.mock.calls[0][0];
    expect(request.curators).toEqual(["Bob", "Alice"]);
    expect(request.prompt.startsWith(request.promptCachePrefix)).toBe(true);
    expect(request.promptCachePrefix).toContain(context);
    expect(request.promptCachePrefix).not.toContain("Alice");
    expect(request.prompt.slice(request.promptCachePrefix.length)).toContain(
      "Curators: Bob, Alice"
    );
  });

  it('repairs zero-decision batch', async () => {
    chatCompletion
      .mockResolvedValueOnce(JSON.stringify({ minutes: [], decisions: [] }))
      .mockResolvedValueOnce(
        '=== DECISIONS_JSON ===\n{"decisions":[{"filename":"1.jpg","decision":"keep","reason":""}]}\n=== END ==='
      );
    await fs.unlink(path.join(tmpDir, '2.jpg'));
    await triageDirectory({
      dir: tmpDir,
      promptPath: promptFile,
      model: 'test-model',
      recurse: false,
    });
    expect(chatCompletion).toHaveBeenCalledTimes(2);
    const secondCall = chatCompletion.mock.calls[1][0];
    expect(secondCall.prompt).toMatch(/Return only the block below/);
    expect(secondCall.prompt).toMatch(/role play as/);
    expect(secondCall.verbosity).toBe('low');
    expect(secondCall.minutesMin).toBe(0);
    expect(secondCall.minutesMax).toBe(0);
    await expect(fs.stat(path.join(tmpDir, '_keep', '1.jpg'))).resolves.toBeTruthy();
  });

  it("stops processing when billing limit is reached", async () => {
    const provider = {
      submit: vi.fn(async () => ({})),
      collect: vi.fn(async () => {
        const err = new Error("Billing hard limit has been reached");
        err.response = {
          data: { error: { message: "Billing hard limit has been reached" } },
        };
        throw err;
      }),
    };
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await expect(
        triageDirectory({
          dir: tmpDir,
          promptPath: promptFile,
          model: "test-model",
          recurse: false,
          provider,
        })
      ).rejects.toMatchObject({ code: "BILLING_LIMIT", exitCode: 75 });
    } finally {
      logSpy.mockRestore();
    }
    expect(provider.submit).toHaveBeenCalledTimes(1);
    await expect(fs.stat(path.join(tmpDir, "1.jpg"))).resolves.toBeTruthy();
    await expect(fs.stat(path.join(tmpDir, "2.jpg"))).resolves.toBeTruthy();
  });

  it("pauses modern exhausted-credit errors without repeating or marking photos for review", async () => {
    const exhausted = new Error(
      "Your account does not have enough credits to perform the requested operation. Please add more credits to your account and try again."
    );
    exhausted.status = 429;
    exhausted.error = {
      message: exhausted.message,
      type: "insufficient_quota",
      code: "insufficient_quota",
    };
    const unexpectedSecondAttempt = new Error(
      "A second submission must never start after credit exhaustion"
    );
    unexpectedSecondAttempt.code = "PROMPT_CACHE_PROBE_MISS";
    const provider = {
      submit: vi.fn(async () => ({})),
      collect: vi
        .fn()
        .mockRejectedValueOnce(exhausted)
        .mockRejectedValueOnce(unexpectedSecondAttempt),
    };
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await expect(
        triageDirectory({
          dir: tmpDir,
          promptPath: promptFile,
          model: "gpt-5.6-terra",
          recurse: false,
          provider,
        })
      ).rejects.toMatchObject({ code: "BILLING_LIMIT" });
    } finally {
      logSpy.mockRestore();
    }

    expect(provider.submit).toHaveBeenCalledTimes(1);
    await expect(fs.stat(path.join(tmpDir, "NEEDS_REVIEW"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    const levelDir = path.join(tmpDir, "_level-001");
    const pause = JSON.parse(
      await fs.readFile(path.join(levelDir, ".batch", "billing-pause.json"), "utf8")
    );
    expect(pause).toMatchObject({
      schemaVersion: 1,
      state: "paused",
      reason: "billing_exhausted",
      code: "BILLING_LIMIT",
      level: 1,
      remainingImages: 2,
      remainingBatches: 1,
      cause: {
        code: "insufficient_quota",
        type: "insufficient_quota",
        status: 429,
      },
    });
    const ledger = await fs.readFile(
      path.join(levelDir, ".batch", "jobs.ndjson"),
      "utf8"
    );
    expect(ledger).toContain('"event":"billing_paused"');
  });

  it("drains successful in-flight batches before reporting a billing pause", async () => {
    for (let i = 3; i <= 11; i++) await fs.writeFile(path.join(tmpDir, `${i}.jpg`), String(i));
    const provider = {
      submit: vi.fn(async ({ images }) => ({ images })),
      collect: vi.fn(async ({ images }) => {
        if (images.length === 1) {
          const err = new Error("Your account does not have enough credits");
          err.code = "insufficient_quota";
          throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
        return {
          raw: JSON.stringify({
            keep: images.map((file) => path.basename(file)),
            aside: [],
          }),
        };
      }),
    };
    await expect(
      triageDirectory({
        dir: tmpDir,
        promptPath: promptFile,
        model: "gpt-5.6-terra",
        recurse: false,
        workers: 2,
        provider,
      })
    ).rejects.toMatchObject({ code: "BILLING_LIMIT" });
    expect((await fs.readdir(path.join(tmpDir, "_keep"))).filter(name => name.endsWith(".jpg"))).toHaveLength(10);
    const pause = JSON.parse(await fs.readFile(
      path.join(tmpDir, "_level-001", ".batch", "billing-pause.json")));
    expect(pause.remainingImages).toBe(1);
  });

  it("clears a billing-pause checkpoint after the next successful batch", async () => {
    const levelDir = path.join(tmpDir, "_level-001");
    const pausePath = path.join(levelDir, ".batch", "billing-pause.json");
    await fs.mkdir(path.dirname(pausePath), { recursive: true });
    await fs.writeFile(
      pausePath,
      JSON.stringify({
        schemaVersion: 1,
        state: "paused",
        reason: "billing_exhausted",
      })
    );
    chatCompletion.mockResolvedValueOnce(
      JSON.stringify({ keep: ["1.jpg"], aside: ["2.jpg"] })
    );

    await triageDirectory({
      dir: tmpDir,
      promptPath: promptFile,
      model: "test-model",
      recurse: false,
    });

    await expect(fs.stat(pausePath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("stops processing when a prompt-cache probe misses", async () => {
    let calls = 0;
    const provider = {
      submit: vi.fn(async () => {
        calls++;
        if (calls === 1) {
          const err = new Error("Prompt-cache probe did not report cached tokens");
          err.code = "PROMPT_CACHE_PROBE_MISS";
          throw err;
        }
        throw new Error("Billing hard limit has been reached");
      }),
      collect: vi.fn(),
    };
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await expect(
        triageDirectory({
          dir: tmpDir,
          promptPath: promptFile,
          model: "test-model",
          recurse: false,
          provider,
        })
      ).rejects.toMatchObject({ code: "PROMPT_CACHE_PROBE_MISS" });
    } finally {
      logSpy.mockRestore();
    }
    expect(provider.submit).toHaveBeenCalledTimes(1);
    await expect(fs.stat(path.join(tmpDir, "1.jpg"))).resolves.toBeTruthy();
    await expect(fs.stat(path.join(tmpDir, "2.jpg"))).resolves.toBeTruthy();
  });

});

describe("cascade scheduler invariants", () => {
  it("does not descend after unanimous aside", async () => {
    const seen = [];
    chatCompletion.mockImplementation(async ({ images }) => {
      const names = images.map((f) => path.basename(f)).sort();
      seen.push(names);
      if (names.includes("1.jpg")) {
        return JSON.stringify({ keep: [], aside: ["1.jpg", "2.jpg"] });
      }
      return JSON.stringify({ keep: [], aside: ["deep.jpg"] });
    });

    await triageDirectory({
      dir: tmpDir,
      promptPath: promptFile,
      model: "test-model",
      recurse: true,
    });

    expect(seen[0]).toEqual(["1.jpg", "2.jpg"]);
    expect(seen).toEqual([["1.jpg", "2.jpg"]]);
  });

  it("returns to base for late-arriving files after a deeper level settles", async () => {
    await fs.rm(path.join(tmpDir, "1.jpg"));
    await fs.rm(path.join(tmpDir, "2.jpg"));
    const keepDir = path.join(tmpDir, "_keep");
    await fs.mkdir(keepDir, { recursive: true });
    await fs.writeFile(path.join(keepDir, "deep.jpg"), "deep");
    const asideDir = path.join(tmpDir, "_aside");
    await fs.mkdir(asideDir, { recursive: true });
    await fs.writeFile(path.join(asideDir, "earlier.jpg"), "aside");
    const seen = [];
    chatCompletion.mockImplementation(async ({ images }) => {
      const names = images.map((f) => path.basename(f)).sort();
      seen.push(names);
      if (names.includes("deep.jpg")) {
        await fs.writeFile(path.join(tmpDir, "late.jpg"), "late");
        return JSON.stringify({ keep: [], aside: ["deep.jpg"] });
      }
      return JSON.stringify({ keep: [], aside: ["late.jpg"] });
    });

    await triageDirectory({
      dir: tmpDir,
      promptPath: promptFile,
      model: "test-model",
      recurse: true,
    });

    expect(seen).toEqual([["deep.jpg"], ["late.jpg"]]);
    await expect(fs.stat(path.join(tmpDir, "_aside", "late.jpg"))).resolves.toBeTruthy();
  });

  it("settles current-level residue before applying the unanimous stop", async () => {
    const seen = [];
    chatCompletion
      .mockImplementationOnce(async ({ images }) => {
        seen.push(images.map((f) => path.basename(f)).sort());
        return JSON.stringify({ keep: [], aside: ["1.jpg"] });
      })
      .mockImplementationOnce(async ({ images }) => {
        seen.push(images.map((f) => path.basename(f)).sort());
        return JSON.stringify({ keep: [], aside: ["2.jpg"] });
      })
      .mockImplementation(async ({ images }) => {
        seen.push(images.map((f) => path.basename(f)).sort());
        return JSON.stringify({ keep: [], aside: images.map((f) => path.basename(f)) });
      });

    await triageDirectory({
      dir: tmpDir,
      promptPath: promptFile,
      model: "test-model",
      recurse: true,
    });

    expect(seen[0]).toEqual(["1.jpg", "2.jpg"]);
    expect(seen[1]).toEqual(["2.jpg"]);
    expect(seen).toHaveLength(2);
  });

  it("reports NEEDS_REVIEW images and blocks descent by default", async () => {
    await fs.mkdir(path.join(tmpDir, "_keep"), { recursive: true });
    await fs.writeFile(path.join(tmpDir, "_keep", "deep.jpg"), "deep");
    await fs.writeFile(path.join(tmpDir, "NEEDS_REVIEW"), "1.jpg\tfailed\n2.jpg\tfailed\n");
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    await triageDirectory({
      dir: tmpDir,
      promptPath: promptFile,
      model: "test-model",
      recurse: true,
    });

    expect(chatCompletion).not.toHaveBeenCalled();
    expect(warnSpy.mock.calls.some(([msg]) => msg.includes("Cascade blocked"))).toBe(true);
    await expect(fs.stat(path.join(tmpDir, "_keep", "deep.jpg"))).resolves.toBeTruthy();
  });

  it("retry-needs-review re-includes held files and clears successful markers", async () => {
    await fs.writeFile(path.join(tmpDir, "NEEDS_REVIEW"), "1.jpg\tfailed\n2.jpg\tfailed\n");
    chatCompletion.mockResolvedValueOnce(
      JSON.stringify({ keep: ["1.jpg"], aside: ["2.jpg"] })
    );

    await triageDirectory({
      dir: tmpDir,
      promptPath: promptFile,
      model: "test-model",
      recurse: false,
      retryNeedsReview: true,
    });

    await expect(fs.stat(path.join(tmpDir, "_keep", "1.jpg"))).resolves.toBeTruthy();
    const marker = await fs.readFile(path.join(tmpDir, "NEEDS_REVIEW"), "utf8");
    expect(marker.trim()).toBe("");
  });

  it("automatically retries a failed level up to twice without a manual restart", async () => {
    const incomplete = JSON.stringify({
      object: "response",
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
      output: [],
    });
    chatCompletion
      .mockResolvedValueOnce(incomplete)
      .mockResolvedValueOnce(incomplete)
      .mockResolvedValueOnce(
        JSON.stringify({ keep: ["1.jpg"], aside: ["2.jpg"] })
      );

    const result = await triageDirectory({
      dir: tmpDir,
      promptPath: promptFile,
      model: "test-model",
      recurse: false,
      retryNeedsReview: true,
      needsReviewRetries: 2,
    });

    expect(result).toEqual({ blocked: false, blockedCount: 0 });
    expect(chatCompletion).toHaveBeenCalledTimes(3);
    await expect(fs.stat(path.join(tmpDir, "_keep", "1.jpg"))).resolves.toBeTruthy();
    await expect(fs.stat(path.join(tmpDir, "_aside", "2.jpg"))).resolves.toBeTruthy();
    const marker = await fs.readFile(path.join(tmpDir, "NEEDS_REVIEW"), "utf8");
    expect(marker.trim()).toBe("");
  });

  it("retries only the failed batch and never resubmits classified files", async () => {
    for (let i = 3; i <= 11; i++) {
      await fs.writeFile(path.join(tmpDir, `${i}.jpg`), String(i));
    }
    let failedNames;
    let singletonCalls = 0;
    const seen = [];
    chatCompletion.mockImplementation(async ({ images }) => {
      const names = images.map((file) => path.basename(file)).sort();
      seen.push(names);
      if (names.length === 1) {
        singletonCalls += 1;
        failedNames = names;
        if (singletonCalls === 1) {
          return JSON.stringify({
            object: "response",
            status: "incomplete",
            incomplete_details: { reason: "max_output_tokens" },
            output: [],
          });
        }
      }
      return JSON.stringify({ keep: [], aside: names });
    });

    await triageDirectory({
      dir: tmpDir,
      promptPath: promptFile,
      model: "test-model",
      recurse: false,
      workers: 1,
      retryNeedsReview: true,
      needsReviewRetries: 2,
    });

    expect(seen).toHaveLength(3);
    expect(seen[2]).toEqual(failedNames);
    expect(seen[2]).toHaveLength(1);
    expect(seen[0].some((name) => seen[2].includes(name))).toBe(false);
  });

  it("persists the two-retry allowance so a restart cannot reset it", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    chatCompletion.mockResolvedValue(
      JSON.stringify({
        object: "response",
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
        output: [],
      })
    );

    const options = {
      dir: tmpDir,
      promptPath: promptFile,
      model: "test-model",
      recurse: false,
      retryNeedsReview: true,
      needsReviewRetries: 2,
    };
    const first = await triageDirectory(options);
    const second = await triageDirectory(options);

    expect(first).toEqual({ blocked: true, blockedCount: 2 });
    expect(second).toEqual({ blocked: true, blockedCount: 2 });
    expect(chatCompletion).toHaveBeenCalledTimes(3);
    expect(
      warnSpy.mock.calls.some(([message]) => message.includes("exhausted (2/2)"))
    ).toBe(true);
  });
});
