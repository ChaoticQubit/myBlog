import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import type { ChatProvider } from "@myblog/persona/prompt";
import { ProviderError } from "@myblog/persona/provider";
import type { RetrievedRow } from "@myblog/persona/retrieve";
import {
  type ChatApiDeps,
  chatResponse,
  FAKE_CHAT_FLAG,
  isKilled,
  keywordQuery,
  MAX_BODY_BYTES,
  productionDeps,
  requestHost,
  visitorKey,
} from "./chat-api";

const SENTINEL = "ZQ-SECRET-5501";
const essay: RetrievedRow = {
  passageId: 1,
  sourceType: "essay",
  sourceId: "live",
  url: "/writing/live",
  title: "Live essay",
  passage: "The second process takes the same run id.",
  method: "fulltext",
  score: 1,
  hash: "a".repeat(64),
};

type Spy = { budget: string[]; provided: number; signals: (AbortSignal | undefined)[] };

function setup(over: Partial<ChatApiDeps> = {}, answer?: ChatProvider["answer"]) {
  const spy: Spy = { budget: [], provided: 0, signals: [] };
  const provider: ChatProvider = {
    answer:
      answer ??
      (async (input, call) => {
        spy.provided += 1;
        spy.signals.push(call?.signal);
        return { text: "Same run id.", citations: [input.passages[0]?.id ?? "none"] };
      }),
  };
  const deps: ChatApiDeps = {
    killed: false,
    provider,
    aiEnabled: async () => true,
    contactPage: async () => true,
    takeBudget: async (visitor) => {
      spy.budget.push(visitor);
      return true;
    },
    chat: {
      retrieve: async () => [essay],
      live: async (hashes) => new Set(hashes),
      persona: async () => ({ voice: "plain", boundaries: "", styleExamples: [] }),
      allow: () => true,
    },
    host: "x.test",
    ...over,
  };
  return { deps, spy };
}

const post = (body: unknown, headers: Record<string, string> = {}, signal?: AbortSignal) =>
  new Request("http://x.test/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });

let quiet: ReturnType<typeof spyOn>;
beforeAll(() => {
  quiet = spyOn(console, "error").mockImplementation(() => {});
});
afterAll(() => quiet.mockRestore());

const ask = { question: "How does the worker restart?" };

describe("a good request", () => {
  test("answers with text and resolved citations, never cached", async () => {
    const { deps, spy } = setup();
    const res = await chatResponse(post(ask), deps);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.json()).toEqual({
      kind: "answer",
      text: "Same run id.",
      citations: [{ id: "s1", label: "Live essay", url: "/writing/live" }],
    });
    expect(spy.budget.length).toBe(1);
    expect(spy.budget[0]).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(spy.budget[0]).not.toContain("203");
  });

  test("weak evidence abstains with a Contact link and no model call", async () => {
    const { deps, spy } = setup({ chat: { ...setup().deps.chat, retrieve: async () => [] } });
    const body = await (await chatResponse(post(ask), deps)).json();
    expect(body).toMatchObject({ kind: "abstain", links: [{ label: "Contact", url: "/contact" }] });
    expect(spy.provided).toBe(0);
  });
});

describe("A15 recovery states", () => {
  test("the kill switch, a missing key and the settings flag each answer 503 before any budget", async () => {
    for (const over of [
      { killed: true },
      { provider: null },
      { aiEnabled: async () => false },
    ] as Partial<ChatApiDeps>[]) {
      const { deps, spy } = setup(over);
      const res = await chatResponse(post(ask), deps);
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "unavailable" });
      expect(spy.budget.length).toBe(0);
      expect(spy.provided).toBe(0);
    }
  });

  test("an exhausted budget is a 429 with Retry-After and no model call", async () => {
    const { deps, spy } = setup({ takeBudget: async () => false });
    const res = await chatResponse(post(ask), deps);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("300");
    expect(await res.json()).toEqual({ error: "rate_limited" });
    expect(spy.provided).toBe(0);
  });

  test("a provider timeout is a 504 and any other failure a bare 503", async () => {
    const slow = setup({}, async () => {
      throw new ProviderError("timeout");
    });
    expect((await chatResponse(post(ask), slow.deps)).status).toBe(504);
    const odd = setup({}, async () => {
      throw new Error(`sk-ant-key ${SENTINEL}`);
    });
    const res = await chatResponse(post(ask), odd.deps);
    expect(res.status).toBe(503);
    expect(await res.text()).toBe('{"error":"unavailable"}');
  });

  test("a visitor who disconnects cancels the model call", async () => {
    const controller = new AbortController();
    const { deps, spy } = setup();
    await chatResponse(post(ask, {}, controller.signal), deps);
    controller.abort();
    expect(spy.signals[0]?.aborted).toBe(true);
  });

  test("a database failure is a bare 503 that logs only the error name", async () => {
    const { deps } = setup({
      takeBudget: async () => {
        throw new Error(`connection to ${SENTINEL} failed`);
      },
    });
    const logs: string[] = [];
    quiet.mockImplementation((...args: unknown[]) => logs.push(args.join(" ")));
    const res = await chatResponse(post(ask), deps);
    quiet.mockImplementation(() => {});
    expect(res.status).toBe(503);
    expect(logs.join("\n")).not.toContain(SENTINEL);
  });
});

describe("the request boundary", () => {
  test("bad bodies are a 400 and never reach the budget", async () => {
    const bodies: [unknown, Record<string, string>?][] = [
      ["not json"],
      [{ question: "" }],
      [{ question: "q", system: "evil" }],
      [{ question: "x".repeat(2001) }],
      [
        {
          question: "q",
          history: Array.from({ length: 7 }, () => ({ role: "visitor", text: "t" })),
        },
      ],
      [{ question: "q", pad: "x".repeat(MAX_BODY_BYTES) }],
      [JSON.stringify(ask), { "content-type": "text/plain" }],
    ];
    for (const [body, headers] of bodies) {
      const { deps, spy } = setup();
      const res = await chatResponse(post(body, headers), deps);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "bad_request" });
      expect(spy.budget.length).toBe(0);
    }
  });

  test("a request from another origin is a 403", async () => {
    const { deps } = setup();
    const res = await chatResponse(post(ask, { origin: "https://evil.example" }), deps);
    expect(res.status).toBe(403);
    const ok = await chatResponse(post(ask, { origin: "http://x.test" }), deps);
    expect(ok.status).toBe(200);
  });

  test("the origin is checked against the Host the browser addressed, not the bound address", async () => {
    const bound = (headers: Record<string, string>) =>
      new Request("http://0.0.0.0:3000/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(ask),
      });
    const viaHost = bound({ host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000" });
    const { deps } = setup({ host: requestHost(viaHost) });
    expect((await chatResponse(viaHost, deps)).status).toBe(200);
    const cross = bound({ host: "127.0.0.1:3000", origin: "https://evil.example" });
    expect((await chatResponse(cross, deps)).status).toBe(403);
    const bad = bound({ host: "127.0.0.1:3000", origin: "not a url" });
    expect((await chatResponse(bad, deps)).status).toBe(403);
    const none = bound({ host: "127.0.0.1:3000" });
    expect((await chatResponse(none, deps)).status).toBe(200);
  });

  test("requestHost falls back to the url host when no Host header is sent", () => {
    expect(
      requestHost(new Request("http://0.0.0.0:3000/x", { headers: { host: "a.test:1" } })),
    ).toBe("a.test:1");
    const plain = new Request("http://0.0.0.0:3000/x");
    const stripped = { url: plain.url, headers: new Headers() } as Request;
    expect(requestHost(stripped)).toBe("0.0.0.0:3000");
  });

  test("productionDeps takes its host from the Host header", () => {
    const req = new Request("http://0.0.0.0:3000/api/chat", {
      headers: { host: "127.0.0.1:3000" },
    });
    expect(productionDeps(req, { MYBLOG_E2E_FAKE_CHAT: "1" }).host).toBe("127.0.0.1:3000");
  });
});

describe("helpers", () => {
  test("the visitor key is stable, salted and holds no address", () => {
    const a = visitorKey(post(ask), "salt");
    expect(a).toBe(visitorKey(post(ask), "salt"));
    expect(a).not.toBe(visitorKey(post(ask), "other"));
    expect(a).not.toBe(visitorKey(post(ask, { "x-forwarded-for": "198.51.100.1" }), "salt"));
    expect(visitorKey(new Request("http://x.test", { method: "POST" }), "")).toMatch(/^[\w-]{32}$/);
  });

  test("the kill switch reads AI_DISABLED", () => {
    expect(
      [undefined, "", "0", "false", " FALSE "].map((v) => isKilled({ AI_DISABLED: v })),
    ).toEqual([false, false, false, false, false]);
    expect(["1", "true", "yes"].map((v) => isKilled({ AI_DISABLED: v }))).toEqual([
      true,
      true,
      true,
    ]);
  });

  test("a long question becomes an OR query of its content words", () => {
    expect(keywordQuery("How does the worker restart after a crash?")).toBe(
      "worker or restart or after or crash",
    );
    expect(keywordQuery("?? !!")).toBe("");
  });
});

describe("the end-to-end fake, which is off unless asked for and never on a Vercel deploy", () => {
  const on = { [FAKE_CHAT_FLAG]: "1" };
  const req = (question: string, visitor: string, signal?: AbortSignal) =>
    post({ question }, { "x-forwarded-for": visitor }, signal);
  const sample: RetrievedRow = {
    ...essay,
    url: "/writing/where-does-an-agent-wake-up",
    title: "Where does an agent wake up?",
    passage: `A second process takes the run. ${"word ".repeat(400)}`,
  };
  const fake = (): ChatApiDeps => {
    const deps = productionDeps(post(ask), on);
    const released = setup().deps.chat;
    return {
      ...deps,
      aiEnabled: async () => true,
      contactPage: async () => true,
      chat: { ...deps.chat, ...released, retrieve: async () => [sample] },
    };
  };

  test("without the flag the deps are the real ones, which are unavailable with no key", async () => {
    const deps = productionDeps(post(ask), {});
    expect(deps.provider).toBeNull();
    expect((await chatResponse(post(ask), deps)).status).toBe(503);
  });

  test("the flag on a Vercel deploy of any kind trips an assertion", () => {
    for (const env of [
      { ...on, VERCEL_ENV: "production" },
      { ...on, VERCEL_ENV: "preview" },
      { ...on, VERCEL: "1" },
    ]) {
      expect(() => productionDeps(post(ask), env)).toThrow();
    }
  });

  test("a question a released passage covers is quoted and cited, within the answer limit", async () => {
    const res = await chatResponse(req("How does an agent wake up?", "a"), fake());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { kind: string; citations: { url: string }[] };
    expect(body.kind).toBe("answer");
    expect(body.citations.map((c) => c.url)).toEqual(["/writing/where-does-an-agent-wake-up"]);
  });

  test("an unknown personal detail abstains and points to Contact", async () => {
    const res = await chatResponse(req("What is Arman's favourite colour?", "b"), fake());
    expect(await res.json()).toMatchObject({ kind: "abstain", links: [{ url: "/contact" }] });
  });

  test("the triggers give a real 504, a real 503 and an unsupported-citation abstention", async () => {
    const status = async (q: string, v: string) => (await chatResponse(req(q, v), fake())).status;
    expect(await status("agent sample-timeout", "c")).toBe(504);
    expect(await status("agent sample-down", "d")).toBe(503);
    const res = await chatResponse(req("agent sample-unsupported", "e"), fake());
    expect(await res.json()).toMatchObject({ kind: "abstain" });
  });

  test("a hanging answer ends when the visitor disconnects", async () => {
    const controller = new AbortController();
    const pending = chatResponse(req("agent sample-hang", "f", controller.signal), fake());
    setTimeout(() => controller.abort(), 20);
    expect((await pending).status).toBe(503);
  });

  test("the budget is three questions per visitor and 429 carries Retry-After", async () => {
    const deps = fake();
    for (let i = 0; i < 3; i += 1) {
      expect((await chatResponse(req("agent", "g"), deps)).status).toBe(200);
    }
    const res = await chatResponse(req("agent", "g"), deps);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("300");
    expect((await chatResponse(req("agent", "h"), deps)).status).toBe(200);
  });
});
