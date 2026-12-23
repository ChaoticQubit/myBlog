import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import {
  AUTOSAVE_PAUSE_MS,
  createSaver,
  initialState,
  leaveGuard,
  leavesPage,
  nextSend,
  postSave,
  RETRY_WAITS_MS,
  type Reply,
  type SaveRequest,
  type SaveState,
  saveKind,
  saveMessage,
  saveStatus,
  saveStep,
} from "./useSave";

type Doc = { text: string };

const start = () => initialState<Doc>({ text: "a" }, "1");
const edit = (state: SaveState<Doc>, text: string) =>
  saveStep(state, { type: "edit", value: { text } });
const send = (state: SaveState<Doc>, id: string) => saveStep(state, { type: "send", id });
const saved = (state: SaveState<Doc>, id: string, version: string) =>
  saveStep(state, {
    type: "answer",
    id,
    answer: { status: "saved", version, value: { text: "stored" } },
  });
const lost = (state: SaveState<Doc>, id: string, retry = true) =>
  saveStep(state, { type: "lost", id, retry, message: "No connection." });

describe("save state", () => {
  test("starts saved with nothing to send", () => {
    expect(saveStatus(start())).toBe("saved");
    expect(nextSend(start())).toBeNull();
    expect(saveStep(start(), { type: "request" })).toEqual(start());
  });

  test("an edit is unsaved and waits for a pause, a request sends at once", () => {
    const edited = edit(start(), "b");
    expect(saveStatus(edited)).toBe("unsaved");
    expect(nextSend(edited)).toBe(AUTOSAVE_PAUSE_MS);
    expect(nextSend(saveStep(edited, { type: "request" }))).toBe(0);
  });

  test("the version of each answer goes into the next request", () => {
    let state = send(edit(start(), "b"), "one");
    expect(state.pending).toMatchObject({ version: "1", value: { text: "b" } });
    state = saved(state, "one", "2");
    expect(saveStatus(state)).toBe("saved");
    state = send(edit(state, "c"), "two");
    expect(state.pending).toMatchObject({ version: "2", value: { text: "c" } });
  });

  test("an edit made while saving stays on screen and is sent next", () => {
    let state = edit(send(edit(start(), "b"), "one"), "c");
    expect(saveStatus(state)).toBe("saving");
    expect(nextSend(state)).toBeNull();
    state = saved(state, "one", "2");
    expect(state.value).toEqual({ text: "c" });
    expect(saveStatus(state)).toBe("unsaved");
    expect(nextSend(state)).toBe(AUTOSAVE_PAUSE_MS);
  });

  test("adopt merges what the server decided, such as the id of a new row", () => {
    type Row = { id: string | null; text: string };
    const adopt = (draft: Row, stored: Row) => ({ ...draft, id: stored.id });
    let state = initialState<Row>({ id: null, text: "" }, null);
    state = saveStep(state, { type: "edit", value: { id: null, text: "b" } });
    state = saveStep(state, { type: "send", id: "one" });
    state = saveStep(state, { type: "edit", value: { id: null, text: "c" } });
    state = saveStep(
      state,
      {
        type: "answer",
        id: "one",
        answer: { status: "saved", version: "1", value: { id: "7", text: "b" } },
      },
      adopt,
    );
    expect(state.value).toEqual({ id: "7", text: "c" });
  });

  test("an answer for a request that is not the running one is ignored", () => {
    const state = send(edit(start(), "b"), "one");
    expect(saved(state, "old", "9")).toBe(state);
    expect(lost(state, "old")).toBe(state);
  });

  test("a lost request is resent unchanged, with growing waits and a limit", () => {
    let state = send(edit(start(), "b"), "one");
    state = edit(lost(state, "one"), "c");
    const waits: (number | null)[] = [nextSend(state)];
    for (let i = 1; i < RETRY_WAITS_MS.length; i += 1) {
      state = lost(send(state, "other"), "one");
      waits.push(nextSend(state));
    }
    expect(waits).toEqual([...RETRY_WAITS_MS]);
    state = send(state, "other");
    expect(state.pending).toMatchObject({ save: "one", version: "1", value: { text: "b" } });
    state = lost(state, "one");
    expect(saveStatus(state)).toBe("failed");
    expect(saveMessage(state)).toBe("No connection.");
    expect(nextSend(state)).toBeNull();
    const again = saveStep(state, { type: "request" });
    expect(nextSend(again)).toBe(0);
    expect(send(again, "other").pending?.save).toBe("one");
    expect(nextSend(edit(state, "d"))).toBe(AUTOSAVE_PAUSE_MS);
  });

  test("asking to save does not skip the wait between retries", () => {
    let state = saveStep(edit(start(), "b"), { type: "request" });
    state = saveStep(send(state, "one"), { type: "request" });
    expect(nextSend(lost(state, "one"))).toBe(RETRY_WAITS_MS[0] as number);
    state = saveStep(lost(state, "one"), { type: "request" });
    expect(nextSend(lost(send(state, "other"), "one"))).toBe(RETRY_WAITS_MS[0] as number);
  });

  test("an answer that cannot be retried fails at once and keeps the request", () => {
    const state = lost(send(edit(start(), "b"), "one"), "one", false);
    expect(saveStatus(state)).toBe("failed");
    expect(state.pending?.save).toBe("one");
    expect(nextSend(state)).toBeNull();
  });

  test("invalid input keeps the text and reports problems by path until an edit", () => {
    let state = send(edit(start(), "b"), "one");
    state = saveStep(state, {
      type: "answer",
      id: "one",
      answer: { status: "invalid", problems: [{ path: "text", reason: "Too short." }] },
    });
    expect(saveStatus(state)).toBe("failed");
    expect(state.problems).toEqual([{ path: "text", reason: "Too short." }]);
    expect(nextSend(state)).toBeNull();
    expect(state.value).toEqual({ text: "b" });
    state = edit(state, "bb");
    expect(nextSend(state)).toBe(AUTOSAVE_PAUSE_MS);
    expect(state.problems).toHaveLength(1);
  });

  test("an invalid answer to an older edit does not block the newer one", () => {
    let state = edit(send(edit(start(), "b"), "one"), "c");
    state = saveStep(state, {
      type: "answer",
      id: "one",
      answer: { status: "invalid", problems: [{ path: "text", reason: "Too short." }] },
    });
    expect(nextSend(state)).toBe(AUTOSAVE_PAUSE_MS);
  });

  test("a conflict stops saving until the owner overwrites on purpose", () => {
    let state = send(edit(start(), "b"), "one");
    state = saveStep(state, {
      type: "answer",
      id: "one",
      answer: { status: "conflict", version: "5" },
    });
    state = edit(state, "c");
    expect(saveStatus(state)).toBe("conflict");
    expect(nextSend(state)).toBeNull();
    expect(nextSend(saveStep(state, { type: "request" }))).toBeNull();
    const over = saveStep(state, { type: "overwrite" });
    expect(nextSend(over)).toBe(0);
    expect(send(over, "two").pending).toMatchObject({ version: "5", value: { text: "c" } });
  });

  test("discard drops the edits so the page can reload without a warning", () => {
    let state = send(edit(start(), "b"), "one");
    state = saveStep(state, {
      type: "answer",
      id: "one",
      answer: { status: "conflict", version: "5" },
    });
    state = saveStep(state, { type: "discard" });
    expect(saveStatus(state)).toBe("saved");
  });

  test("a row that is gone stays failed", () => {
    let state = send(edit(start(), "b"), "one");
    state = saveStep(state, { type: "answer", id: "one", answer: { status: "not_found" } });
    state = saveStep(edit(state, "c"), { type: "request" });
    expect(saveStatus(state)).toBe("failed");
    expect(nextSend(state)).toBeNull();
  });

  test("an unexpected answer shows only the reference and a new request is allowed", () => {
    let state = send(edit(start(), "b"), "one");
    state = saveStep(state, {
      type: "answer",
      id: "one",
      answer: { status: "unexpected", id: "ref-1" },
    });
    expect(saveMessage(state)).toContain("ref-1");
    expect(nextSend(saveStep(state, { type: "request" }))).toBe(0);
  });

  test("impossible events trip an assertion", () => {
    const sending = send(edit(start(), "b"), "one");
    expect(() => send(sending, "two")).toThrow("a save is already running");
    expect(() => send(start(), "one")).toThrow("there is nothing to save");
    const conflicted = saveStep(sending, {
      type: "answer",
      id: "one",
      answer: { status: "conflict", version: "5" },
    });
    expect(() => send(conflicted, "two")).toThrow("a conflict must be resolved first");
    expect(() => saveStep(start(), { type: "overwrite" })).toThrow("there is no conflict");
  });
});

function harness(post: (request: SaveRequest<Doc>) => Promise<Reply<Doc>>) {
  const timers = new Map<number, () => void>();
  let next = 0;
  let ids = 0;
  const saver = createSaver<Doc>({
    value: { text: "" },
    version: "0",
    post,
    newId: () => {
      ids += 1;
      return `id-${ids}`;
    },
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
    const [first] = timers;
    if (first === undefined) return false;
    timers.delete(first[0]);
    first[1]();
    return true;
  };
  return { saver, tick, timers };
}

const flushMicrotasks = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("saver", () => {
  test("a new item cannot be saved without a way to learn its id", () => {
    const post = async (): Promise<Reply<Doc>> => ({
      kind: "answer",
      answer: { status: "not_found" },
    });
    const create = { value: { text: "" }, version: null, post };
    expect(() => createSaver<Doc>(create)).toThrow("a new item needs adopt");
    expect(() => createSaver<Doc>({ ...create, adopt: (draft) => draft })).not.toThrow();
  });

  test("keeps one timer and tells listeners", async () => {
    const sent: SaveRequest<Doc>[] = [];
    const { saver, tick, timers } = harness(async (request) => {
      sent.push(request);
      return {
        kind: "answer",
        answer: { status: "saved", version: "1", value: request.value },
      };
    });
    let calls = 0;
    const stop = saver.subscribe(() => {
      calls += 1;
    });
    saver.edit({ text: "a" });
    saver.edit({ text: "ab" });
    expect(timers.size).toBe(1);
    tick();
    await flushMicrotasks();
    expect(sent).toEqual([{ save: "id-1", version: "0", value: { text: "ab" } }]);
    expect(saveStatus(saver.get())).toBe("saved");
    expect(calls).toBeGreaterThan(0);
    stop();
  });

  test("a post that throws counts as a lost request", async () => {
    const { saver, tick } = harness(async () => {
      throw new Error("boom");
    });
    saver.edit({ text: "a" });
    tick();
    await flushMicrotasks();
    expect(saver.get().retries).toBe(1);
  });

  test("any order of edits, saves and lost answers ends with the last edit stored", async () => {
    const action = fc.oneof(
      fc.string({ maxLength: 3 }).map((text) => ({ type: "edit" as const, text })),
      fc.constant({ type: "tick" as const }),
      fc.constant({ type: "save" as const }),
      fc.record({
        type: fc.constant("answer" as const),
        fate: fc.constantFrom("delivered", "answerLost", "requestLost"),
      }),
    );
    await fc.assert(
      fc.asyncProperty(fc.array(action, { maxLength: 40 }), async (actions) => {
        const server = { version: 0, text: "", done: new Map<string, string>() };
        const waiting: ((fate: string) => void)[] = [];
        let running = 0;
        let most = 0;
        let conflicts = 0;
        const { saver, tick } = harness(
          (request) =>
            new Promise<Reply<Doc>>((resolve) => {
              running += 1;
              most = Math.max(most, running);
              waiting.push((fate) => {
                running -= 1;
                const lostReply: Reply<Doc> = { kind: "lost", retry: true, message: "lost" };
                if (fate === "requestLost") return resolve(lostReply);
                let version = server.done.get(request.save);
                if (version === undefined) {
                  if (request.version !== String(server.version)) {
                    conflicts += 1;
                    return resolve({
                      kind: "answer",
                      answer: { status: "conflict", version: String(server.version) },
                    });
                  }
                  server.version += 1;
                  server.text = request.value.text;
                  version = String(server.version);
                  server.done.set(request.save, version);
                }
                if (fate === "answerLost") return resolve(lostReply);
                resolve({
                  kind: "answer",
                  answer: { status: "saved", version, value: request.value },
                });
              });
            }),
        );
        let last: string | null = null;
        for (const step of actions) {
          if (step.type === "edit") {
            last = step.text;
            saver.edit({ text: step.text });
          } else if (step.type === "tick") tick();
          else if (step.type === "save") saver.save();
          else waiting.shift()?.(step.fate);
          await flushMicrotasks();
        }
        saver.save();
        for (let i = 0; i < 100; i += 1) {
          tick();
          waiting.shift()?.("delivered");
          await flushMicrotasks();
        }
        expect(most).toBeLessThanOrEqual(1);
        expect(conflicts).toBe(0);
        expect(saveStatus(saver.get())).toBe("saved");
        if (last !== null) expect(server.text).toBe(last);
      }),
    );
  });
});

describe("postSave", () => {
  const request: SaveRequest<Doc> = { save: "abcdefgh", version: "1", value: { text: "a" } };
  const reply = (body: string, status: number) =>
    postSave<Doc>("/x", async () => new Response(body, { status }))(request);

  test("sends exact JSON and reads every answer", async () => {
    let seen: RequestInit | undefined;
    await postSave<Doc>("/x", async (_url, init) => {
      seen = init;
      return Response.json({ status: "not_found" });
    })(request);
    expect(seen?.method).toBe("POST");
    expect(seen?.headers).toEqual({ "Content-Type": "application/json" });
    expect(JSON.parse(String(seen?.body))).toEqual(request);
    for (const answer of [
      { status: "saved", version: "2", value: { text: "a" } },
      { status: "invalid", problems: [{ path: "", reason: "No." }] },
      { status: "not_found" },
      { status: "conflict", version: "3" },
      { status: "unexpected", id: "r" },
    ]) {
      expect(await reply(JSON.stringify(answer), 200)).toEqual({
        kind: "answer",
        answer: answer as never,
      });
    }
  });

  test("only a request that did not get through is retried", async () => {
    const down = await postSave<Doc>("/x", async () => {
      throw new TypeError("fetch failed");
    })(request);
    expect(down).toMatchObject({ kind: "lost", retry: true });
    expect(await reply("Forbidden", 403)).toMatchObject({ kind: "lost", retry: false });
    expect(await reply("<html>", 500)).toMatchObject({ kind: "lost", retry: false });
    for (const body of ["null", '{"status":"saved"}', '{"status":"other"}', "[]"]) {
      expect(await reply(body, 200)).toMatchObject({ kind: "lost", retry: false });
    }
  });
});

describe("leavesPage", () => {
  const click = (anchor: object | null, over: object = {}) =>
    ({
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      defaultPrevented: false,
      target: { closest: () => anchor },
      ...over,
    }) as unknown as MouseEvent;
  const link = (href: string, over: object = {}) => ({
    getAttribute: (name: string) => (name === "href" ? href : null),
    hasAttribute: () => false,
    target: "",
    ...over,
  });

  test("is true only for a plain click on a link that replaces this page", () => {
    expect(leavesPage(click(link("/shelf")))).toBe(true);
    expect(leavesPage(click(null))).toBe(false);
    expect(leavesPage(click(link("#part")))).toBe(false);
    expect(leavesPage(click(link("/shelf", { target: "_blank" })))).toBe(false);
    expect(leavesPage(click(link("/f", { hasAttribute: () => true })))).toBe(false);
    expect(leavesPage(click(link("/shelf"), { metaKey: true }))).toBe(false);
    expect(leavesPage(click(link("/shelf"), { button: 1 }))).toBe(false);
    expect(leavesPage(click(link("/shelf"), { defaultPrevented: true }))).toBe(false);
  });

  test("leaving with unsaved edits asks once, and asks again if the page stays", () => {
    let unsaved = true;
    let agrees = false;
    let asked = 0;
    let now = 10_000;
    const guard = leaveGuard(
      () => unsaved,
      () => {
        asked += 1;
        return agrees;
      },
      () => now,
    );
    const event = (over: object = {}) => {
      const seen = { prevented: false };
      const preventDefault = () => {
        seen.prevented = true;
      };
      return {
        seen,
        event: click(link("/shelf"), { preventDefault, stopPropagation: () => {}, ...over }),
      };
    };
    const refused = event();
    guard.click(refused.event);
    expect(refused.seen.prevented).toBe(true);
    const direct = event();
    guard.beforeUnload(direct.event);
    expect(direct.seen.prevented).toBe(true);

    agrees = true;
    const agreed = event();
    guard.click(agreed.event);
    guard.beforeUnload(agreed.event);
    expect(agreed.seen.prevented).toBe(false);
    expect(asked).toBe(2);

    now += 5_000;
    const later = event();
    guard.beforeUnload(later.event);
    expect(later.seen.prevented).toBe(true);

    unsaved = false;
    const clean = event();
    guard.click(clean.event);
    guard.beforeUnload(clean.event);
    expect(clean.seen.prevented).toBe(false);
    expect(asked).toBe(2);
  });

  test("two unsaved parts of one page ask once about one click, and both take the yes", () => {
    let asked = 0;
    const ask = () => {
      asked += 1;
      return true;
    };
    const parts = [leaveGuard(() => true, ask), leaveGuard(() => true, ask)];
    let prevented = false;
    const event = click(link("/shelf"), {
      preventDefault: () => {
        prevented = true;
      },
    });
    for (const part of parts) part.click(event);
    expect(asked).toBe(1);
    for (const part of parts) part.beforeUnload(event);
    expect(prevented).toBe(false);

    const later = click(link("/shelf"));
    for (const part of parts) part.click(later);
    expect(asked).toBe(2);
  });
});

test("tells a wrong field, a lost connection and a refusal apart", () => {
  const sent = send(edit(start(), "b"), "s1");
  const lost = (state: SaveState<Doc>, retry: boolean) =>
    saveStep(state, { type: "lost", id: "s1", retry, message: "no" });
  const answered = (answer: Parameters<typeof saveStep<Doc, Doc>>[1] & { type: "answer" }) =>
    saveKind(saveStep(sent, answer));
  expect(saveKind(start())).toBe("saved");
  expect(saveKind(sent)).toBe("saving");
  expect(saveKind(lost(sent, true))).toBe("retrying");
  expect(saveKind(lost(sent, false))).toBe("refused");
  let state = sent;
  for (const _ of RETRY_WAITS_MS) state = send(lost(state, true), "s1");
  expect(saveKind(lost(state, true))).toBe("lost");
  const invalid = { status: "invalid" as const, problems: [{ path: "text", reason: "no" }] };
  expect(answered({ type: "answer", id: "s1", answer: invalid })).toBe("field");
  expect(answered({ type: "answer", id: "s1", answer: { status: "not_found" } })).toBe("refused");
  expect(answered({ type: "answer", id: "s1", answer: { status: "conflict", version: "2" } })).toBe(
    "conflict",
  );
});
