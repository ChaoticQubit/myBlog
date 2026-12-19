import { describe, expect, test } from "bun:test";
import {
  acquire,
  buildRequest,
  initial,
  pageSlug,
  readResponse,
  reduce,
  release,
  safeHref,
  type Turn,
  waitText,
} from "./PersonaPanel";

const visitor = (text: string): Turn => ({ role: "visitor", text });
const answer = (text: string): Turn => ({
  role: "assistant",
  kind: "answer",
  text,
  citations: [{ id: "s1", label: "Sample essay", url: "/writing/sample" }],
});

describe("pageSlug", () => {
  test("is the slug of an essay page and nothing else", () => {
    expect(pageSlug("/writing/where-does-an-agent-wake-up")).toBe("where-does-an-agent-wake-up");
    expect(pageSlug("/writing/where-does-an-agent-wake-up/")).toBe("where-does-an-agent-wake-up");
    expect(pageSlug("/writing")).toBeNull();
    expect(pageSlug("/")).toBeNull();
    expect(pageSlug("/projects/x")).toBeNull();
    expect(pageSlug("/writing/Upper")).toBeNull();
    expect(pageSlug(`/writing/${"a".repeat(101)}`)).toBeNull();
  });
});

describe("buildRequest", () => {
  test("sends exactly question, history and page", () => {
    const body = buildRequest([], "What is here?", null);
    expect(Object.keys(body).sort()).toEqual(["history", "page", "question"]);
    expect(body).toEqual({ question: "What is here?", history: [], page: null });
  });

  test("keeps the last six turns, each cut to 2000 characters", () => {
    const prior: Turn[] = Array.from({ length: 9 }, (_, i) =>
      i % 2 === 0 ? visitor(`q${i}`) : answer(`a${i}${"x".repeat(2500)}`),
    );
    const { history } = buildRequest(prior, "next", "slug-a");
    expect(history).toHaveLength(6);
    expect(history[0]?.role).toBe("assistant");
    expect(history[0]?.text).toHaveLength(2000);
    expect(history.at(-1)).toEqual({ role: "visitor", text: "q8" });
  });
});

describe("readResponse", () => {
  test("reads an answer and an abstention", () => {
    const body = { kind: "answer", text: "Yes.", citations: [{ id: "s1", label: "L", url: "/u" }] };
    expect(readResponse(200, null, body)).toEqual({
      ok: true,
      turn: { role: "assistant", kind: "answer", text: "Yes.", citations: body.citations },
    });
    const abstain = {
      kind: "abstain",
      text: "No.",
      links: [{ label: "Contact", url: "/contact" }],
    };
    expect(readResponse(200, null, abstain)).toEqual({
      ok: true,
      turn: { role: "assistant", kind: "abstain", text: "No.", links: abstain.links },
    });
  });

  test("a 200 that is not an answer is a network failure, never a crash", () => {
    for (const body of [
      null,
      "x",
      {},
      { kind: "answer" },
      { kind: "answer", text: "", citations: [] },
    ]) {
      expect(readResponse(200, null, body)).toEqual({ ok: false, failure: "network" });
    }
  });

  test("maps every status the route can send", () => {
    expect(readResponse(503, null, null)).toEqual({ ok: false, failure: "unavailable" });
    expect(readResponse(504, null, null)).toEqual({ ok: false, failure: "timeout" });
    expect(readResponse(400, null, null)).toEqual({ ok: false, failure: "rejected" });
    expect(readResponse(403, null, null)).toEqual({ ok: false, failure: "rejected" });
    expect(readResponse(500, null, null)).toEqual({ ok: false, failure: "unavailable" });
    expect(readResponse(429, "300", null)).toEqual({
      ok: false,
      failure: "rate_limited",
      retryAfter: 300,
    });
  });

  test("a missing or absurd Retry-After is bounded", () => {
    expect(readResponse(429, null, null)).toMatchObject({ retryAfter: 300 });
    expect(readResponse(429, "abc", null)).toMatchObject({ retryAfter: 300 });
    expect(readResponse(429, "0", null)).toMatchObject({ retryAfter: 1 });
    expect(readResponse(429, "999999", null)).toMatchObject({ retryAfter: 3600 });
  });
});

describe("safeHref", () => {
  test("allows only a path on this site", () => {
    expect(safeHref("/writing/a")).toBe("/writing/a");
    expect(safeHref("//evil.example")).toBeNull();
    expect(safeHref("/\\evil.example")).toBeNull();
    expect(safeHref("https://evil.example")).toBeNull();
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref("")).toBeNull();
  });
});

describe("waitText", () => {
  test("speaks in seconds under a minute and minutes after", () => {
    expect(waitText(30)).toBe("30 seconds");
    expect(waitText(1)).toBe("1 second");
    expect(waitText(300)).toBe("5 minutes");
    expect(waitText(61)).toBe("2 minutes");
    expect(waitText(60)).toBe("1 minute");
  });
});

describe("reduce", () => {
  test("send records the question and waits; an answer returns to ready", () => {
    const sent = reduce(initial, { type: "send", question: "Hi?" });
    expect(sent.turns).toEqual([visitor("Hi?")]);
    expect(sent.phase).toEqual({ name: "pending", question: "Hi?" });
    const done = reduce(sent, { type: "answered", turn: answer("Hello.") });
    expect(done.turns).toHaveLength(2);
    expect(done.phase).toEqual({ name: "ready" });
  });

  test("a failure or a stop keeps the question so Retry can resend it once", () => {
    const sent = reduce(initial, { type: "send", question: "Hi?" });
    const failed = reduce(sent, { type: "failed", failure: "timeout" });
    expect(failed.phase).toEqual({ name: "failed", failure: "timeout", question: "Hi?" });
    const retried = reduce(failed, { type: "retry" });
    expect(retried.turns).toEqual([visitor("Hi?")]);
    expect(retried.phase).toEqual({ name: "pending", question: "Hi?" });
    const stopped = reduce(retried, { type: "stopped" });
    expect(stopped.phase).toEqual({ name: "stopped", question: "Hi?" });
    expect(reduce(stopped, { type: "retry" }).phase).toEqual({ name: "pending", question: "Hi?" });
  });

  test("a rate limit remembers the wait", () => {
    const sent = reduce(initial, { type: "send", question: "Hi?" });
    const limited = reduce(sent, { type: "failed", failure: "rate_limited", retryAfter: 300 });
    expect(limited.phase).toEqual({
      name: "failed",
      failure: "rate_limited",
      question: "Hi?",
      retryAfter: 300,
    });
  });

  test("clear empties the conversation", () => {
    const sent = reduce(initial, { type: "send", question: "Hi?" });
    expect(reduce(sent, { type: "clear" })).toEqual(initial);
  });

  test("a stray event cannot move a conversation that is not waiting", () => {
    expect(reduce(initial, { type: "stopped" })).toEqual(initial);
    expect(reduce(initial, { type: "retry" })).toEqual(initial);
    expect(reduce(initial, { type: "failed", failure: "timeout" })).toEqual(initial);
    expect(reduce(initial, { type: "answered", turn: answer("x") })).toEqual(initial);
  });
});

describe("one request per tab", () => {
  test("a second request waits for the first", () => {
    const first = acquire();
    expect(first).not.toBeNull();
    expect(acquire()).toBeNull();
    release(first as AbortController);
    const next = acquire();
    expect(next).not.toBeNull();
    release(next as AbortController);
  });

  test("releasing a request that is not the held one trips the invariant", () => {
    const held = acquire() as AbortController;
    expect(() => release(new AbortController())).toThrow("releases the request it holds");
    release(held);
    expect(() => release(held)).toThrow("releases the request it holds");
  });
});
