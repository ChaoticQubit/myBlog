import { describe, expect, test } from "bun:test";
import {
  createUploadQueue,
  LOST_UPLOAD,
  outcomeOf,
  type Send,
  uploadsRunning,
} from "./uploadQueue";

const file = (name: string) => new File(["x"], name);
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

type Call = {
  name: string;
  progress: (share: number) => void;
  signal: AbortSignal;
  answer: (outcome: Awaited<ReturnType<Send>>) => void;
  fail: () => void;
};

function held() {
  const calls: Call[] = [];
  const send: Send = (sent, progress, signal) =>
    new Promise((resolve, reject) => {
      calls.push({
        name: sent.name,
        progress,
        signal,
        answer: resolve,
        fail: () => reject(new Error("sample")),
      });
      signal.addEventListener("abort", () => reject(new Error("aborted")));
    });
  let stored = 0;
  const queue = createUploadQueue(send, () => {
    stored += 1;
  });
  const states = () => queue.get().uploads.map((each) => `${each.name}:${each.state}`);
  return { queue, calls, states, stored: () => stored };
}

const added = { state: "added", words: "Added.", id: "1" } as const;

describe("adding files", () => {
  test("sends one file at a time, in the order chosen", async () => {
    const { queue, calls, states, stored } = held();
    queue.add([file("a.png"), file("b.png")]);
    queue.add([file("c.png")]);
    expect(calls.map((call) => call.name)).toEqual(["a.png"]);
    expect(states()).toEqual(["a.png:sending", "b.png:waiting", "c.png:waiting"]);

    calls[0]?.answer(added);
    await settled();
    expect(calls.map((call) => call.name)).toEqual(["a.png", "b.png"]);
    expect(states()).toEqual(["a.png:added", "b.png:sending", "c.png:waiting"]);
    expect(stored()).toBe(1);
  });

  test("goes on after a refused file and one whose sending failed", async () => {
    const { queue, calls, states } = held();
    queue.add([file("a.gif"), file("b.png"), file("c.png")]);
    calls[0]?.answer({ state: "refused", words: "GIF files are not taken." });
    await settled();
    calls[1]?.fail();
    await settled();
    calls[2]?.answer(added);
    await settled();
    expect(states()).toEqual(["a.gif:refused", "b.png:lost", "c.png:added"]);
    expect(queue.get().uploads[1]?.words).toBe(LOST_UPLOAD);
    expect(queue.get().said).toBe("c.png: Added.");
    expect(uploadsRunning(queue.get().uploads)).toBe(false);
  });

  test("shows the share sent, then that the picture is being worked on", async () => {
    const { queue, calls } = held();
    queue.add([file("a.png")]);
    calls[0]?.progress(0.5);
    expect(queue.get().uploads[0]).toMatchObject({ state: "sending", share: 0.5 });
    calls[0]?.progress(1);
    expect(queue.get().uploads[0]).toMatchObject({ state: "working", share: 1 });
  });

  test("refuses a share that is not between nothing and all", () => {
    const { queue, calls } = held();
    queue.add([file("a.png")]);
    expect(() => calls[0]?.progress(2)).toThrow("share of the file");
  });
});

describe("cancelling and clearing", () => {
  test("stops the file being sent and goes on to the next", async () => {
    const { queue, calls, states, stored } = held();
    queue.add([file("a.png"), file("b.png")]);
    queue.cancel(queue.get().uploads[0]?.key as number);
    await settled();
    expect(calls[0]?.signal.aborted).toBe(true);
    expect(states()).toEqual(["a.png:cancelled", "b.png:sending"]);
    expect(stored()).toBe(1);
  });

  test("drops a waiting file without sending it", async () => {
    const { queue, calls, states } = held();
    queue.add([file("a.png"), file("b.png")]);
    queue.cancel(queue.get().uploads[1]?.key as number);
    calls[0]?.answer(added);
    await settled();
    expect(states()).toEqual(["a.png:added", "b.png:cancelled"]);
    expect(calls).toHaveLength(1);
  });

  test("cannot stop a file the dashboard already holds whole", () => {
    const { queue, calls, states } = held();
    queue.add([file("a.png")]);
    calls[0]?.progress(1);
    queue.cancel(queue.get().uploads[0]?.key as number);
    expect(calls[0]?.signal.aborted).toBe(false);
    expect(states()).toEqual(["a.png:working"]);
  });

  test("throws for a file that is not in the list", () => {
    expect(() => held().queue.cancel(99)).toThrow("not in the list");
  });

  test("clears the finished files and keeps the ones still to do", async () => {
    const { queue, calls, states } = held();
    queue.add([file("a.png"), file("b.png")]);
    calls[0]?.answer(added);
    await settled();
    queue.dismiss();
    expect(states()).toEqual(["b.png:sending"]);
  });

  test("leaving stops everything that can still be stopped", async () => {
    const { queue, calls, states } = held();
    queue.add([file("a.png"), file("b.png")]);
    queue.stop();
    await settled();
    expect(calls).toHaveLength(1);
    expect(states()).toEqual(["a.png:cancelled", "b.png:cancelled"]);
  });
});

describe("what the dashboard answered", () => {
  const saved = (value: object) => ({ status: "saved", version: "v", value });

  test("tells an added picture from one that was there", () => {
    expect(outcomeOf(200, saved({ id: "7", name: "a", duplicate: false }))).toEqual({
      state: "added",
      words: "Added.",
      id: "7",
    });
    const note = "This picture is already in the library as a.";
    expect(outcomeOf(200, saved({ id: "7", name: "a", duplicate: true, note }))).toEqual({
      state: "there",
      words: note,
      id: "7",
    });
  });

  test("passes on the dashboard's own words for a refusal", () => {
    const problems = [{ path: "", reason: "This file is over 25 MB." }];
    expect(outcomeOf(413, { status: "invalid", problems })).toEqual({
      state: "refused",
      words: "This file is over 25 MB.",
    });
  });

  test("says what happened when there are no words to pass on", () => {
    expect(outcomeOf(500, { status: "unexpected", id: "ref-1" }).words).toContain("ref-1");
    expect(outcomeOf(403, null).words).toContain("start link");
    expect(outcomeOf(502, "<html>").words).toContain("could not be read");
    expect(outcomeOf(502, "<html>").state).toBe("lost");
  });
});
