import { describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import * as gate from "../proxy.ts";
import { KEY_COOKIE, KEY_ENV } from "./access-key.ts";
import { type ActionRoute, action, DEFAULT_MAX_BYTES, ownerProblem } from "./action.ts";
import type { Database } from "./database.ts";

const noDatabase: Database = () => {
  throw new Error("select secret_column from t: password=hunter2");
};

const route: ActionRoute<{ title: string }, { title: string }> = {
  parse: (value) => {
    const title = (value as { title?: unknown } | null)?.title;
    if (title === "explode") throw new Error("parser broke");
    return typeof title === "string"
      ? { ok: true, data: { title } }
      : { ok: false, problems: [{ path: "title", reason: "Enter a title." }] };
  },
  save: async () => ({ status: "not_found" }),
};

const envelope = (value: unknown, over: object = {}) =>
  JSON.stringify({ save: "abcdefgh", version: null, value, ...over });

const post = (body: BodyInit, type = "application/json") =>
  new Request("http://admin.localhost:4100/x/save", {
    method: "POST",
    headers: { "Content-Type": type },
    body,
  });

async function call(request: Request, over: Partial<typeof route> = {}) {
  const logged: unknown[][] = [];
  const handler = action(
    { ...route, ...over },
    { database: noDatabase, log: (...line) => logged.push(line) },
  );
  const response = await handler(request);
  return { status: response.status, answer: await response.json(), logged };
}

describe("action", () => {
  test("accepts only the exact JSON content type", async () => {
    for (const type of ["text/plain", "application/json; charset=utf-8", "Application/JSON", ""]) {
      const { status, answer } = await call(post(envelope({ title: "a" }), type));
      expect(status).toBe(415);
      expect(answer.status).toBe("invalid");
    }
  });

  test("refuses a body over the limit, declared or streamed", async () => {
    const big = envelope({ title: "x".repeat(DEFAULT_MAX_BYTES) });
    expect((await call(post(big))).status).toBe(413);
    const chunks = new ReadableStream({
      start(controller) {
        for (let i = 0; i < 4; i += 1) controller.enqueue(new Uint8Array(40).fill(32));
        controller.close();
      },
    });
    expect((await call(post(chunks), { maxBytes: 100 })).status).toBe(413);
  });

  test("a route can raise the limit", async () => {
    const big = envelope({ title: 5, padding: "x".repeat(DEFAULT_MAX_BYTES) });
    const { status } = await call(post(big), { maxBytes: 2 * DEFAULT_MAX_BYTES });
    expect(status).toBe(422);
  });

  test("a limit that is not a positive integer trips an assertion", () => {
    for (const maxBytes of [0, -1, 1.5, Number.NaN]) {
      expect(() => action({ ...route, maxBytes })).toThrow("the size limit");
    }
  });

  test("refuses malformed JSON, bad UTF-8 and a wrong envelope", async () => {
    const bodies: BodyInit[] = [
      "{",
      "",
      "null",
      "[]",
      new Uint8Array([34, 255, 34]),
      JSON.stringify({ version: null, value: {} }),
      envelope({}, { save: "short" }),
      envelope({}, { version: 3 }),
      envelope({}, { version: "" }),
      JSON.stringify({ save: "abcdefgh", version: null }),
    ];
    for (const body of bodies) {
      const { status, answer } = await call(post(body));
      expect(status).toBe(400);
      expect(answer.status).toBe("invalid");
      expect(answer.problems[0].path).toBe("");
    }
  });

  test("gives the parser's problems back with their paths", async () => {
    const { status, answer } = await call(post(envelope({ title: 1 })));
    expect(status).toBe(422);
    expect(answer).toEqual({
      status: "invalid",
      problems: [{ path: "title", reason: "Enter a title." }],
    });
  });

  test("logs an unexpected error once and answers with its id only", async () => {
    for (const title of ["a", "explode"]) {
      const { status, answer, logged } = await call(post(envelope({ title })));
      expect(status).toBe(500);
      expect(Object.keys(answer).sort()).toEqual(["id", "status"]);
      expect(answer.status).toBe("unexpected");
      expect(logged).toHaveLength(1);
      expect(String(logged[0]?.[0])).toContain(answer.id);
    }
  });
});

describe("ownerProblem", () => {
  const error = (code: string, constraint_name?: string) => ({
    code,
    constraint_name,
    message: "duplicate key value violates unique constraint",
    detail: "Key (slug)=(private) already exists.",
  });

  test("maps a known constraint, then the route's own, then a plain fallback by code", () => {
    expect(ownerProblem(error("23505", "articles_slug_key"))?.path).toBe("slug");
    const own = { path: "title", reason: "Shorten the title." };
    expect(ownerProblem(error("23514", "x_check"), { x_check: own })).toEqual(own);
    for (const code of ["23505", "23514", "23503"]) {
      const problem = ownerProblem(error(code, "constructor"));
      expect(problem?.path).toBe("");
      expect(JSON.stringify(problem)).not.toContain("private");
      expect(JSON.stringify(problem)).not.toContain("constraint");
    }
  });

  test("leaves every other error as unexpected", () => {
    expect(ownerProblem(error("23502", "articles_slug_key"))).toBeNull();
    expect(ownerProblem(error("42601"))).toBeNull();
    expect(ownerProblem(new Error("x"))).toBeNull();
    expect(ownerProblem(null)).toBeNull();
  });
});

describe("the proxy guard on a new JSON save route", () => {
  const key = "k".repeat(64);
  const run = (headers: Record<string, string>) => {
    const previous = process.env[KEY_ENV];
    process.env[KEY_ENV] = key;
    try {
      return gate.proxy(
        new NextRequest("http://admin.localhost:4100/brand-new/save", {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: "{}",
        }),
      );
    } finally {
      if (previous === undefined) delete process.env[KEY_ENV];
      else process.env[KEY_ENV] = previous;
    }
  };
  const good = {
    host: "admin.localhost:4100",
    origin: "http://admin.localhost:4100",
    cookie: `${KEY_COOKIE}=${key}`,
  };

  test("covers every path, because no matcher narrows it", () => {
    expect("config" in gate).toBe(false);
  });

  test("lets through only the right Host, Origin and key together", () => {
    expect(run(good).headers.get("x-middleware-next")).toBe("1");
    const { origin, cookie, ...bare } = good;
    for (const headers of [
      { ...bare, cookie },
      { ...bare, origin },
      { ...good, origin: "http://evil.invalid" },
      { ...good, host: "evil.invalid" },
      { ...good, cookie: `${KEY_COOKIE}=wrong` },
    ]) {
      expect(run(headers).status).toBe(403);
    }
  });
});
