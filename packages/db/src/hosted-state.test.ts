import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askJob, freshState, readState, recoverJobs, takeJob, writeState } from "./hosted-state.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hosted-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the job queue", () => {
  test("hands a fixed verb over once", async () => {
    const asked = askJob(dir, "copy");
    await Bun.sleep(10);
    expect(takeJob(dir)).toBe("copy");
    expect(takeJob(dir)).toBeNull();
    expect(await asked).toBe(true);
  });

  test("withdraws a request no helper takes", async () => {
    expect(await askJob(dir, "setup", { claimMs: 20, pollMs: 5 })).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });

  test.each([".job-drop-00000000-0000-0000-0000-000000000000", ".job-copy-x", ".ask-copy"])(
    "serves nothing for %s",
    (name) => {
      writeFileSync(join(dir, name), "");
      expect(takeJob(dir)).toBeNull();
    },
  );
});

describe("the state file", () => {
  test("is absent until a job writes it, and trips when damaged", () => {
    expect(readState(dir)).toBeNull();
    writeFileSync(join(dir, "state.json"), "{ half");
    expect(() => readState(dir)).toThrow();
    writeState(dir, { ...freshState("abcdefgh"), job: { verb: "copy" } as never });
    expect(() => readState(dir)).toThrow("damaged");
  });

  test("says a job left running has failed", () => {
    writeState(dir, {
      ...freshState("abcdefgh"),
      job: { verb: "copy", state: "running", words: "", steps: [{ title: "a", state: "running" }] },
    });
    recoverJobs(dir);
    expect(readState(dir)?.job).toMatchObject({ state: "failed", steps: [{ state: "failed" }] });
  });
});
