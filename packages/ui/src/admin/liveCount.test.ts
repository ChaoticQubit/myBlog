import { describe, expect, test } from "bun:test";
import { changeSettled, countReader, onSettled, readWaiting } from "./liveCount";
import { postSave } from "./useSave";

const flush = () => new Promise((done) => setTimeout(done, 0));

function harness() {
  const timers = new Map<number, () => void>();
  const reads: ((count: number | null) => void)[] = [];
  const applied: (number | null)[] = [];
  let next = 0;
  const reader = countReader({
    read: () => new Promise((resolve) => reads.push(resolve)),
    apply: (count) => applied.push(count),
    setTimer: (run) => {
      next += 1;
      timers.set(next, run);
      return next;
    },
    clearTimer: (handle) => {
      timers.delete(handle as number);
    },
  });
  const tick = () => {
    for (const [handle, run] of [...timers]) {
      timers.delete(handle);
      run();
    }
  };
  return { reader, reads, applied, tick };
}

describe("reading how many changes wait", () => {
  test("saves close together lead to one read", async () => {
    const { reader, reads, applied, tick } = harness();
    reader.ask();
    reader.ask();
    reader.ask();
    tick();
    expect(reads).toHaveLength(1);
    reads[0]?.(3);
    await flush();
    expect(applied).toEqual([3]);
  });

  test("a read that started before the last save settled never wins", async () => {
    const { reader, reads, applied, tick } = harness();
    reader.ask();
    tick();
    reader.ask();
    reader.ask();
    tick();
    expect(reads).toHaveLength(1);
    reads[0]?.(1);
    await flush();
    expect(applied).toEqual([]);
    tick();
    expect(reads).toHaveLength(2);
    reads[1]?.(2);
    await flush();
    expect(applied).toEqual([2]);
  });
});

describe("the count as the server answers it", () => {
  const answering = (body: unknown) => async () => Response.json(body);
  const review = (token: string, changes: unknown[]) => ({
    status: "ok",
    review: { token, changes },
  });

  test("is the number of changes, zero included", async () => {
    expect(await readWaiting(answering(review("t", [{}, {}])))).toBe(2);
    expect(await readWaiting(answering(review("t", [])))).toBe(0);
  });

  test("is unknown, never zero, when it cannot be read", async () => {
    expect(await readWaiting(answering(review("", [])))).toBeNull();
    expect(await readWaiting(answering({ status: "unexpected", id: "x" }))).toBeNull();
    expect(await readWaiting(answering(null))).toBeNull();
    expect(await readWaiting(answering({ status: "ok", review: { token: "t" } }))).toBeNull();
    expect(await readWaiting(async () => new Response("<html>"))).toBeNull();
    expect(
      await readWaiting(async () => {
        throw new TypeError("offline");
      }),
    ).toBeNull();
  });
});

describe("the signal that something settled", () => {
  test("is sent after every save request, however it ends", async () => {
    let heard = 0;
    const stop = onSettled(() => {
      heard += 1;
    });
    const request = { save: "a", version: null, value: {} };
    await postSave("/x", async () => Response.json({ status: "not_found" }))(request);
    await postSave("/x", async () => new Response("no", { status: 403 }))(request);
    await postSave("/x", async () => {
      throw new TypeError("offline");
    })(request);
    expect(heard).toBe(3);
    stop();
    changeSettled();
    expect(heard).toBe(3);
  });
});
