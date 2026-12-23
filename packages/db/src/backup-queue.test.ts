import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearQueue, lastBackup, requestBackup, serveBackups } from "./backup-queue";

const quick = { claimMs: 300, doneMs: 1000, pollMs: 10 };
let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "queue-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function served(make: () => void) {
  const answer = requestBackup(dir, quick);
  while (serveBackups(dir, make) === 0) await Bun.sleep(5);
  return answer;
}

describe("asking for a backup", () => {
  test("the worker makes one and the asker hears it", async () => {
    let made = 0;
    expect(await served(() => made++)).toBe("done");
    expect(made).toBe(1);
    expect(readdirSync(dir)).toEqual([]);
  });

  test("a backup that throws is a failure", async () => {
    expect(
      await served(() => {
        throw new Error("no room");
      }),
    ).toBe("failed");
    expect(readdirSync(dir)).toEqual([]);
  });

  test("with no worker it says so and leaves nothing to run later", async () => {
    expect(await requestBackup(dir, quick)).toBe("not_running");
    expect(readdirSync(dir)).toEqual([]);
  });

  test("a worker that never finishes is a failure", async () => {
    const answer = requestBackup(dir, quick);
    await Bun.sleep(20);
    const [ask] = readdirSync(dir);
    rmSync(join(dir, ask as string));
    expect(await answer).toBe("failed");
  });

  test("a starting worker drops what an earlier one left", () => {
    writeFileSync(join(dir, ".ask-old"), "");
    writeFileSync(join(dir, ".done-old"), "done");
    writeFileSync(join(dir, "local-20260101T000000Z.sql"), "x");
    clearQueue(dir);
    expect(readdirSync(dir)).toEqual(["local-20260101T000000Z.sql"]);
  });
});

describe("the last backup", () => {
  test("is the newest finished file, by the time in its name", () => {
    for (const name of [
      "local-20260102T030405Z.sql",
      "prod-20260103T000000Z.sql",
      "local-20260109T000000Z.sql.partial",
      "notes.sql",
    ]) {
      writeFileSync(join(dir, name), "x");
    }
    expect(lastBackup(dir)?.toISOString()).toBe("2026-01-03T00:00:00.000Z");
  });

  test("is nothing when there is no folder", () => {
    expect(lastBackup(join(dir, "absent"))).toBeNull();
  });
});
