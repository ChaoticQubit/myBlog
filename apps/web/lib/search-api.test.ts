import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { EMBED_DIMENSIONS } from "@myblog/search/embed";
import type { Candidate } from "@myblog/search/rank";
import { embedFromEnv, readSearchable, type SearchDeps, searchResponse } from "./search-api";

let id = 1;

function cand(sourceType: string, sourceId: string, over: Partial<Candidate> = {}): Candidate {
  const path = sourceType === "project" ? "projects" : "writing";
  return {
    passageId: id++,
    sourceType,
    sourceId,
    anchor: "",
    url: `/${path}/${sourceId}`,
    title: `Title ${sourceId}`,
    passage: `Passage of ${sourceId}.`,
    method: "fulltext",
    score: 1,
    publishedOn: null,
    ...over,
  };
}

function deps(found: Candidate[] | null, over: Partial<SearchDeps> = {}) {
  const calls: { text: string; embedding: number[] | null }[] = [];
  const value: SearchDeps = {
    embed: async () => null,
    query: async (text, embedding) => {
      calls.push({ text, embedding });
      return found;
    },
    ...over,
  };
  return { value, calls };
}

const get = (query: string, d: SearchDeps) =>
  searchResponse(new URL(`http://x.test/api/search${query}`), d);

let quiet: ReturnType<typeof spyOn>;
beforeAll(() => {
  quiet = spyOn(console, "error").mockImplementation(() => {});
});
afterAll(() => quiet.mockRestore());

describe("the request boundary", () => {
  test("a missing, blank, repeated or oversized query is a 400 JSON error that is never cached", async () => {
    const { value, calls } = deps([]);
    const bad = [
      ["", "bad_query"],
      ["?q=", "bad_query"],
      ["?q=%20%09%0A", "bad_query"],
      ["?q=a&q=b", "bad_query"],
      [`?q=${"a".repeat(201)}`, "query_too_long"],
    ] as const;
    for (const [query, error] of bad) {
      const res = await get(query, value);
      expect(res.status).toBe(400);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.json()).toEqual({ error });
    }
    expect(calls.length).toBe(0);
  });

  test("the longest allowed query is answered", async () => {
    const { value, calls } = deps([]);
    expect((await get(`?q=${"a".repeat(200)}`, value)).status).toBe(200);
    expect(calls.length).toBe(1);
  });

  test("a bad cursor is a 400 before any work", async () => {
    const { value, calls } = deps([]);
    for (const cursor of ["-1", "5", "1e1", "100", "abc", "010", "10&cursor=20"]) {
      const res = await get(`?q=a&cursor=${cursor}`, value);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "bad_cursor" });
    }
    expect(calls.length).toBe(0);
  });
});

describe("what may be shown", () => {
  test("a page with no route is left out, and every other live kind is shown", async () => {
    const { value } = deps([
      cand("essay", "a", { score: 9 }),
      cand("update", "b", { score: 8, url: "/writing/b#update_u" }),
      cand("project", "c", { score: 7 }),
      cand("unfinished", "d", { score: 6 }),
      cand("resume", "resume", { score: 5 }),
      cand("shelf", "7", { score: 4, url: "/shelf" }),
      cand("page", "privacy", { score: 3, url: "/privacy" }),
      cand("page", "colophon", { score: 2, url: "/colophon" }),
    ]);
    const body = (await (await get("?q=none", value)).json()) as { results: { url: string }[] };
    expect(body.results.map((r) => r.url)).toEqual([
      "/writing/a",
      "/writing/b#update_u",
      "/projects/c",
      "/writing/d",
      "/writing/resume",
      "/shelf",
      "/privacy",
    ]);
  });

  test("nothing released, or search turned off, is the same bare 503", async () => {
    const { value } = deps(null);
    const res = await get("?q=x", value);
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toBe('{"error":"unavailable"}');
  });
});

describe("the answer", () => {
  test("is JSON that is never cached, with the mode and only plain fields", async () => {
    const { value } = deps([cand("essay", "live", { publishedOn: "2026-01-02" })]);
    const res = await get("?q=title", value);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body).toEqual({
      mode: "keyword",
      results: [
        {
          kind: "essay",
          title: "Title live",
          url: "/writing/live",
          snippet: "Passage of live.",
          date: "2026-01-02",
        },
      ],
      next: null,
    });
  });

  test("pages by cursor and names no total", async () => {
    const many = Array.from({ length: 23 }, (_, i) =>
      cand("essay", "live", { passageId: 1000 + i, sourceId: `e${i}`, url: `/writing/e${i}` }),
    );
    const { value } = deps(many);
    const first = (await (await get("?q=x", value)).json()) as Record<string, unknown>;
    expect((first.results as unknown[]).length).toBe(10);
    expect(first.next).toBe("10");
    expect(Object.keys(first).sort()).toEqual(["mode", "next", "results"]);
    const last = (await (await get("?q=x&cursor=20", value)).json()) as Record<string, unknown>;
    expect((last.results as unknown[]).length).toBe(3);
    expect(last.next).toBeNull();
  });

  test("hybrid when the query was embedded, and the vector reaches the query", async () => {
    const vector = Array.from({ length: EMBED_DIMENSIONS }, () => 0.5);
    const { value, calls } = deps([], { embed: async () => vector });
    const body = (await (await get("?q=%20two%20%20words%20", value)).json()) as { mode: string };
    expect(body.mode).toBe("hybrid");
    expect(calls[0]).toEqual({ text: "two words", embedding: vector });
  });
});

describe("when something fails", () => {
  test("a failed embed is not an error: keyword ranking still answers", async () => {
    const { value, calls } = deps([cand("essay", "live")]);
    const body = (await (await get("?q=title", value)).json()) as {
      mode: string;
      results: unknown[];
    };
    expect(body.mode).toBe("keyword");
    expect(body.results.length).toBe(1);
    expect(calls[0]?.embedding).toBeNull();
  });

  test("a database failure is a bare 503 that repeats nothing about the cause", async () => {
    const { value } = deps([], {
      query: async () => {
        throw new Error("password authentication failed for user web_reader at db.internal");
      },
    });
    const res = await get("?q=x", value);
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const text = await res.text();
    expect(text).toBe('{"error":"unavailable"}');
  });

  test("a request that outlives its deadline is a 503", async () => {
    const { value } = deps([], {
      query: () => new Promise<Candidate[] | null>(() => {}),
      deadlineMs: 30,
    });
    const started = performance.now();
    const res = await get("?q=x", value);
    expect(res.status).toBe(503);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe("embedFromEnv", () => {
  let server: ReturnType<typeof Bun.serve>;
  let mode = "ok";
  const seen: { secret: string | null; body: unknown }[] = [];

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      async fetch(request) {
        seen.push({ secret: request.headers.get("x-embed-secret"), body: await request.json() });
        if (mode === "hang") return new Promise<Response>(() => {});
        if (mode === "error") return new Response("boom", { status: 500 });
        return Response.json({
          embeddings: [Array.from({ length: EMBED_DIMENSIONS }, () => 0.25)],
        });
      },
    });
  });
  afterAll(() => server.stop(true));

  const env = () => ({ EMBED_URL: `http://127.0.0.1:${server.port}`, EMBED_SECRET: "s3cret" });

  test("sends the query with the secret header and returns the vector", async () => {
    mode = "ok";
    const vector = await embedFromEnv(env())("hello");
    expect(vector?.length).toBe(EMBED_DIMENSIONS);
    expect(seen.at(-1)).toEqual({ secret: "s3cret", body: { input: ["hello"] } });
  });

  test("an error answer, a hang and missing settings all give null", async () => {
    mode = "error";
    expect(await embedFromEnv(env())("hello")).toBeNull();
    mode = "hang";
    const started = performance.now();
    expect(await embedFromEnv(env(), 80)("hello")).toBeNull();
    expect(performance.now() - started).toBeLessThan(2000);
    expect(await embedFromEnv({})("hello")).toBeNull();
    expect(await embedFromEnv({ EMBED_URL: env().EMBED_URL })("hello")).toBeNull();
  });
});

describe("readSearchable", () => {
  test("reads the build's slugs and ignores anything malformed", () => {
    const ok = readSearchable({ MYBLOG_SEARCHABLE: '{"essays":["a","b"],"unfinished":["n"]}' });
    expect([...ok.essays]).toEqual(["a", "b"]);
    expect([...ok.unfinished]).toEqual(["n"]);
    for (const bad of ["", "not json", "null", "[]", '{"essays":"a"}', '{"essays":[1,{}]}']) {
      const none = readSearchable({ MYBLOG_SEARCHABLE: bad });
      expect(none.essays.size).toBe(0);
      expect(none.unfinished.size).toBe(0);
    }
  });
});
