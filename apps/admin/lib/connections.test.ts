import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { freshState, takeJob, writeState } from "@myblog/db/hosted-state";
import {
  connectionRoutes,
  connectionStore,
  connectionsFile,
  type Fetch,
  readConnections,
  testKey,
} from "./connections.ts";

const SECRET = "made-up-SECRET-0123456789abcdefgh";
const OTHER = "made-up-OTHER-9876543210zyxwvutsr";
const SERVICES = ["vercel", "github", "anthropic"] as const;
const NOW = new Date("2026-12-22T12:00:00.000Z");

let root = "";
let file = "";
let printed: string[] = [];
let spies: { mockRestore: () => void }[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "connections-"));
  file = join(root, "secrets", "connections.json");
  printed = [];
  spies = (["log", "error", "warn", "info", "debug"] as const).map((name) =>
    spyOn(console, name).mockImplementation((...parts: unknown[]) => {
      printed.push(Bun.inspect(parts));
    }),
  );
});

afterEach(async () => {
  for (const spy of spies) spy.mockRestore();
  await rm(root, { recursive: true, force: true });
});

const mode = async (path: string) => (await stat(path)).mode & 0o777;
const stored = async () => JSON.parse(await readFile(file, "utf8"));

async function plant(text: string, fileMode = 0o600): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, text);
  await chmod(file, fileMode);
}

const GOOD: Readonly<Record<string, object>> = {
  "https://api.vercel.com/v2/user": { user: { id: "u1" } },
  "https://api.github.com/user": { login: "sample-person" },
  "https://api.anthropic.com/v1/models": { data: [] },
};

type Sent = { url: string; init: RequestInit };

function service(answer: (url: string) => Response | Promise<Response>) {
  const sent: Sent[] = [];
  const fetch: Fetch = async (url, init) => {
    sent.push({ url, init });
    return await answer(url);
  };
  return { sent, fetch };
}

const works = () => service((url) => Response.json(GOOD[url]));
const refuses = () => service(() => new Response(`the key ${SECRET} is bad`, { status: 401 }));
const down = () =>
  service(() => {
    throw new Error(`connect failed for ${SECRET}`);
  });

function routes(fetch: Fetch, timeoutMs = 200) {
  return connectionRoutes({ path: file, fetch, timeoutMs, now: () => NOW });
}

type Route =
  | "key-save"
  | "key-test"
  | "key-remove"
  | "supabase-save"
  | "supabase-remove"
  | "supabase-run"
  | "supabase-status";

async function post(
  table: ReturnType<typeof routes>,
  route: Route,
  value: unknown,
  save: string = randomUUID(),
) {
  const response = await table[route](
    new Request("http://admin.localhost:4100/settings/save/x", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ save, version: null, value }),
    }),
  );
  const text = await response.text();
  return { status: response.status, text, body: JSON.parse(text) };
}

const noLeak = (...texts: string[]) => {
  for (const text of [...texts, ...printed]) {
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("made-up-SECRET");
  }
};

describe("where the keys live", () => {
  test("is secrets/connections.json under the repository folder", () => {
    expect(connectionsFile({}, "/repo/apps/admin")).toBe("/repo/secrets/connections.json");
    expect(connectionsFile({ ADMIN_CONTENT_ROOT: "/tmp/x" }, "/repo/apps/admin")).toBe(
      "/tmp/x/secrets/connections.json",
    );
  });
});

describe("the file", () => {
  test("is 0600 in a 0700 folder, whatever the umask", async () => {
    const before = process.umask(0o000);
    try {
      await connectionStore(file).save("vercel", SECRET);
    } finally {
      process.umask(before);
    }
    expect(await mode(file)).toBe(0o600);
    expect(await mode(dirname(file))).toBe(0o700);
    expect((await stored()).services.vercel.key).toBe(SECRET);
    expect(await readdir(dirname(file))).toEqual(["connections.json"]);
  });

  test("narrows a folder that was made too open, as a mount point is", async () => {
    await mkdir(dirname(file), { recursive: true });
    await chmod(dirname(file), 0o755);
    await connectionStore(file).save("github", SECRET);
    expect(await mode(dirname(file))).toBe(0o700);
  });

  test("keeps the old content when the write stops before the rename", async () => {
    await connectionStore(file).save("vercel", SECRET);
    const crashing = connectionStore(file, {
      rename: async () => {
        throw new Error("power cut");
      },
    });
    await expect(crashing.save("vercel", OTHER)).rejects.toThrow("power cut");
    expect((await stored()).services.vercel.key).toBe(SECRET);
    expect(await readdir(dirname(file))).toEqual(["connections.json"]);
  });

  test("sweeps a half written copy that an earlier crash left", async () => {
    await connectionStore(file).save("vercel", SECRET);
    await writeFile(join(dirname(file), ".connections-dead.tmp"), "{ half");
    expect((await connectionStore(file).read()).ok).toBe(true);
    await connectionStore(file).remove("vercel");
    expect(await readdir(dirname(file))).toEqual(["connections.json"]);
  });

  test("keeps both keys when two saves run at once", async () => {
    await Promise.all([
      connectionStore(file).save("vercel", SECRET),
      connectionStore(file).save("github", OTHER),
    ]);
    const { services } = await stored();
    expect(services.vercel.key).toBe(SECRET);
    expect(services.github.key).toBe(OTHER);
  });

  test("trips rather than write a key that cannot go in a header", async () => {
    await expect(connectionStore(file).save("vercel", "short")).rejects.toThrow(
      "only a checked key may be written",
    );
    await expect(connectionStore(file).save("vercel", `${SECRET}\n`)).rejects.toThrow(
      "only a checked key may be written",
    );
  });

  const BROKEN: readonly (readonly [string, string])[] = [
    ["not JSON", `{"version":1,"services":{"vercel":{"key":"${SECRET}"`],
    ["a wrong version", `{"version":2,"services":{}}`],
    ["an unknown field", `{"version":1,"services":{},"more":"${SECRET}"}`],
    ["an unknown service", `{"version":1,"services":{"aws":null}}`],
    [
      "a key with a space",
      `{"version":1,"services":{"vercel":{"id":"a","key":"a b","test":null}}}`,
    ],
    [
      "an unknown result",
      `{"version":1,"services":{"vercel":{"id":"a","key":"${SECRET}","test":{"result":"yes","at":"x"}}}}`,
    ],
  ];

  test.each(BROKEN)("that holds %s is reported and left alone", async (_what, text) => {
    await plant(text);
    const read = await connectionStore(file).read();
    expect(read).toMatchObject({ ok: false });
    for (const route of ["key-save", "key-test", "key-remove"] as const) {
      const value =
        route === "key-save" ? { service: "vercel", key: OTHER } : { service: "vercel" };
      const answer = await post(routes(works().fetch), route, value);
      expect(answer.status).toBe(422);
      expect(answer.body.problems[0].reason).toContain("secrets/connections.json");
      noLeak(answer.text);
    }
    noLeak(JSON.stringify(read));
    expect(await readFile(file, "utf8")).toBe(text);
  });

  test.each([0o640, 0o604, 0o644, 0o666, 0o700])(
    "with mode %s is refused with the command that fixes it",
    async (wide) => {
      const text = `{"version":1,"services":{}}`;
      await plant(text, wide);
      const answer = await post(routes(works().fetch), "key-save", {
        service: "vercel",
        key: SECRET,
      });
      expect(answer.body.problems[0].reason).toContain("chmod 600 secrets/connections.json");
      expect(await readFile(file, "utf8")).toBe(text);
      expect(await mode(file)).toBe(wide);
      noLeak(answer.text);
    },
  );

  test("that is a link or a folder is not followed", async () => {
    await mkdir(dirname(file), { recursive: true });
    const elsewhere = join(root, "elsewhere.json");
    await writeFile(elsewhere, `{"version":1,"services":{}}`, { mode: 0o600 });
    await symlink(elsewhere, file);
    expect(await connectionStore(file).read()).toMatchObject({ ok: false });
    await rm(file);
    await mkdir(file);
    expect(await connectionStore(file).read()).toMatchObject({ ok: false });
  });
});

describe("the test call", () => {
  const AT = {
    vercel: "https://api.vercel.com/v2/user",
    github: "https://api.github.com/user",
    anthropic: "https://api.anthropic.com/v1/models",
  };

  test.each(SERVICES)("asks %s once, read only, with no redirects", async (name) => {
    const up = works();
    expect(await testKey(name, SECRET, { fetch: up.fetch })).toBe("works");
    expect(up.sent).toHaveLength(1);
    const [{ url, init }] = up.sent as [Sent];
    expect(url).toBe(AT[name]);
    expect(init.method).toBe("GET");
    expect(init.redirect).toBe("manual");
    expect(init.body).toBeUndefined();
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${SECRET}`);
  });

  test("sends the headers each service asks for", async () => {
    const up = works();
    for (const name of SERVICES) await testKey(name, SECRET, { fetch: up.fetch });
    const [, github, anthropic] = up.sent.map(({ init }) => new Headers(init.headers));
    expect(github?.get("user-agent")).toBe("local-admin");
    expect(github?.get("accept")).toBe("application/vnd.github+json");
    expect(github?.get("x-github-api-version")).toBe("2026-03-10");
    expect(anthropic?.get("anthropic-version")).toBe("2026-10-21");
  });

  const ANSWERS: readonly (readonly [string, () => Response, string])[] = [
    ["a 401", () => new Response("no", { status: 401 }), "refused"],
    ["a 403", () => new Response("no", { status: 403 }), "refused"],
    [
      "a spent rate limit",
      () => new Response("no", { status: 403, headers: { "x-ratelimit-remaining": "0" } }),
      "unexpected",
    ],
    ["a 429", () => new Response("slow", { status: 429 }), "unexpected"],
    ["a 500", () => new Response("oops", { status: 500 }), "unexpected"],
    [
      "a redirect",
      () => new Response(null, { status: 302, headers: { location: "https://evil.test/" } }),
      "unexpected",
    ],
    ["a page that is not JSON", () => new Response("<html>"), "unexpected"],
    ["JSON of another shape", () => Response.json({ hello: 1 }), "unexpected"],
    [
      "a huge answer",
      () => Response.json({ login: "x", user: {}, data: [], pad: "a".repeat(2_000_000) }),
      "unexpected",
    ],
  ];

  test.each(ANSWERS)("reads %s", async (_what, answer, result) => {
    const up = service(answer);
    expect(await testKey("github", SECRET, { fetch: up.fetch })).toBe(result as never);
    expect(up.sent).toHaveLength(1);
  });

  test("stops reading a huge answer early", async () => {
    let pulled = 0;
    const endless = service(
      () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              pulled += 1;
              controller.enqueue(new Uint8Array(64 * 1024));
            },
          }),
        ),
    );
    expect(await testKey("vercel", SECRET, { fetch: endless.fetch })).toBe("unexpected");
    expect(pulled).toBeLessThan(10);
  });

  test("does not follow a real redirect or wait for a silent real server", async () => {
    const asked: string[] = [];
    const server = Bun.serve({
      port: 0,
      fetch: (request) => {
        const { pathname } = new URL(request.url);
        asked.push(pathname);
        if (pathname === "/silent") return new Promise<Response>(() => {});
        return new Response(null, { status: 302, headers: { location: "/elsewhere" } });
      },
    });
    const at =
      (path: string): Fetch =>
      (_url, init) =>
        fetch(new URL(path, server.url), init);
    try {
      expect(await testKey("vercel", SECRET, { fetch: at("/moved") })).toBe("unexpected");
      const silent = await testKey("vercel", SECRET, { fetch: at("/silent"), timeoutMs: 100 });
      expect(silent).toBe("unreachable");
      expect(asked).toEqual(["/moved", "/silent"]);
    } finally {
      server.stop(true);
    }
  });

  test("calls a service that fails or never answers unreachable", async () => {
    expect(await testKey("vercel", SECRET, { fetch: down().fetch })).toBe("unreachable");
    const hangs: Fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    expect(await testKey("vercel", SECRET, { fetch: hangs, timeoutMs: 20 })).toBe("unreachable");
    noLeak();
  });

  test("gives up on a body that never ends in time", async () => {
    const slow: Fetch = async (_url, init) =>
      new Response(
        new ReadableStream({
          start(controller) {
            init.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
          },
        }),
      );
    expect(await testKey("vercel", SECRET, { fetch: slow, timeoutMs: 20 })).toBe("unreachable");
  });
});

describe("saving, testing and removing", () => {
  test.each([
    ["works", works],
    ["refused", refuses],
    ["unreachable", down],
    ["unexpected", () => service(() => new Response(SECRET, { status: 500 }))],
  ] as const)("keeps the key and records %s without saying the key", async (result, make) => {
    const up = make();
    const table = routes(up.fetch);
    const id = randomUUID();
    const answer = await post(table, "key-save", { service: "vercel", key: ` ${SECRET}\n` }, id);
    expect(answer.body).toEqual({
      status: "saved",
      version: "kept",
      value: { saved: true, test: { result, ago: "just now" } },
    });
    expect((await stored()).services.vercel).toMatchObject({
      key: SECRET,
      test: { result, at: NOW.toISOString() },
    });
    const again = await post(table, "key-save", { service: "vercel", key: ` ${SECRET}\n` }, id);
    expect(again.text).toBe(answer.text);
    expect(up.sent).toHaveLength(1);
    const tested = await post(table, "key-test", { service: "vercel" });
    expect(tested.body.value.test.result).toBe(result);
    const view = await readConnections({ path: file, now: () => NOW, github: async () => null });
    expect(view.keys?.vercel).toEqual({ saved: true, test: { result, ago: "just now" } });
    noLeak(answer.text, again.text, tested.text, JSON.stringify(view));
  });

  const REFUSED: readonly (readonly [string, unknown])[] = [
    ["nothing", ""],
    ["too short a key", "abc"],
    ["too long a key", "a".repeat(513)],
    ["a key with a space inside", `${SECRET} x`],
    ["a key with a line break inside", `${SECRET}\r\nx-evil: 1`],
    ["a key outside ASCII", `${SECRET}é`],
    ["a number", 1234567890123456],
  ];

  test.each(REFUSED)("refuses %s at its field", async (_what, key) => {
    const up = works();
    const answer = await post(routes(up.fetch), "key-save", { service: "vercel", key });
    expect(answer.status).toBe(422);
    expect(answer.body.problems[0].path).toBe("key");
    expect(up.sent).toHaveLength(0);
    await expect(stat(file)).rejects.toThrow();
    noLeak(answer.text);
  });

  test.each([
    { service: "aws", key: SECRET },
    { service: "vercel", key: SECRET, [SECRET]: 1 },
    { [SECRET]: 1 },
    SECRET,
    null,
  ])("refuses a request of another shape without repeating it", async (value) => {
    for (const route of ["key-save", "key-test", "key-remove"] as const) {
      const answer = await post(routes(works().fetch), route, value);
      expect(answer.status).toBe(422);
      noLeak(answer.text);
    }
  });

  test("never sends a key when the request cannot be read", async () => {
    const response = await routes(works().fetch)["key-save"](
      new Request("http://admin.localhost:4100/settings/save/key-save", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: `{"value":{"key":"${SECRET}"`,
      }),
    );
    expect(response.status).toBe(400);
    noLeak(await response.text());
  });

  test("says nothing of the key when the folder cannot be made", async () => {
    await writeFile(join(root, "secrets"), "a file where the folder goes");
    const answer = await post(routes(works().fetch), "key-save", {
      service: "vercel",
      key: SECRET,
    });
    expect(answer.status).not.toBe(200);
    noLeak(answer.text);
  });

  test("logs no error text when saving fails", async () => {
    const table = connectionRoutes({
      path: file,
      fetch: works().fetch,
      rename: async () => {
        throw new Error(`rename failed near ${SECRET}`);
      },
    });
    const answer = await post(table, "key-save", { service: "vercel", key: SECRET });
    expect(answer.body.status).toBe("unexpected");
    expect(printed.join()).toContain("admin save failed");
    noLeak(answer.text);
  });

  test("forgets the result when a key is replaced, and all of it when removed", async () => {
    await post(routes(works().fetch), "key-save", { service: "vercel", key: SECRET });
    await connectionStore(file).save("vercel", OTHER);
    const read = await connectionStore(file).read(NOW);
    expect(read.ok && read.keys.vercel).toEqual({ saved: true, test: null });

    const removed = await post(routes(works().fetch), "key-remove", { service: "vercel" });
    expect(removed.body.value).toEqual({ saved: false, test: null });
    expect(await readFile(file, "utf8")).not.toContain(OTHER);
    const none = await post(routes(works().fetch), "key-test", { service: "vercel" });
    expect(none.body.problems[0].reason).toBe("No key is saved for this service.");
  });

  test("does not give a new key the result of the one it replaced", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let asked = () => {};
    const started = new Promise<void>((resolve) => {
      asked = resolve;
    });
    const slow = service(async (url) => {
      asked();
      await held;
      return Response.json(GOOD[url]);
    });
    const first = post(routes(slow.fetch, 5_000), "key-save", { service: "vercel", key: SECRET });
    await started;
    await connectionStore(file).save("vercel", OTHER);
    release();
    expect((await first).body.value).toEqual({ saved: true, test: null });
    expect((await stored()).services.vercel).toMatchObject({ key: OTHER, test: null });
  });
});

describe("what the page is told", () => {
  test("has a state for each service and the GitHub name and sync", async () => {
    const view = await readConnections({
      path: file,
      now: () => NOW,
      github: async () => ({ login: "sample-person", synced: new Date("2026-12-22T11:00:00Z") }),
      backedUp: () => "2026-12-22T09:00:00.000Z",
    });
    expect(view).toEqual({
      supabase: {
        saved: false,
        lastBackup: "3 hours ago",
        hosted: { use: "local", setUp: false, copy: null, job: null, problem: null },
      },
      database: "up",
      problem: null,
      github: { login: "sample-person", lastSync: "1 hour ago" },
      keys: {
        vercel: { saved: false, test: null },
        github: { saved: false, test: null },
        anthropic: { saved: false, test: null },
      },
    });
  });

  test("says the database does not answer, and why the file cannot be used", async () => {
    await plant("nonsense");
    const view = await readConnections({
      path: file,
      github: async () => {
        throw new Error("no database");
      },
    });
    expect(view.database).toBe("down");
    expect(view.keys).toBeNull();
    expect(view.github).toEqual({ login: null, lastSync: null });
    expect(view.problem).toContain("secrets/connections.json");
  });

  test.each([
    [0, "just now"],
    [59, "just now"],
    [60, "1 minute ago"],
    [7_199, "1 hour ago"],
    [7_200, "2 hours ago"],
    [172_800, "2 days ago"],
  ])("tells %s seconds as %s", async (seconds, words) => {
    const view = await readConnections({
      path: file,
      now: () => NOW,
      github: async () => ({ login: "", synced: new Date(NOW.getTime() - seconds * 1000) }),
    });
    expect(view.github).toEqual({ login: null, lastSync: words });
  });
});

describe("the hosted database address", () => {
  const address = (password: string, ref = "abcdefghijklmnopqrst") =>
    `postgresql://postgres.${ref}:${password}@aws-0-eu-west-1.pooler.supabase.com:5432/postgres`;
  const kept = async () => JSON.parse(await readFile(file, "utf8")).hosted;
  const save = (value: unknown) => post(connectionRoutes({ path: file }), "supabase-save", value);

  test("is kept beside the keys, with three passwords and a salt made for it", async () => {
    await connectionStore(file).save("vercel", SECRET);
    const answer = await save({ address: address("hunter2-hunter2") });
    expect(answer.body).toEqual({ status: "saved", version: "kept", value: null });
    const held = await kept();
    expect(held.address).toBe(address("hunter2-hunter2"));
    const made = [held.webReader, held.indexer, held.ownerAdmin, held.salt];
    expect(new Set(made).size).toBe(4);
    for (const secret of made) expect(secret).toMatch(/^[A-Za-z0-9_-]{32,128}$/);
    expect((await connectionStore(file).read()).ok).toBe(true);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  test("keeps the passwords for the same project and makes new ones for another", async () => {
    await save({ address: address("first-password") });
    const first = await kept();
    await save({ address: address("second-password") });
    expect({ ...(await kept()), address: first.address }).toEqual(first);
    await save({ address: address("second-password", "zzzzzzzzzzzzzzzzzzzz") });
    expect((await kept()).ownerAdmin).not.toBe(first.ownerAdmin);
  });

  test("is refused with a plain sentence that repeats nothing, and nothing is written", async () => {
    const bad = address("hunter2-hunter2").replace(":5432", ":6543");
    const answer = await save({ address: bad });
    expect(answer.body.status).toBe("invalid");
    expect(answer.body.problems[0].path).toBe("address");
    expect(JSON.stringify(answer.body)).not.toContain("hunter2");
    await expect(stat(file)).rejects.toThrow();
  });

  test("is removed on its own and leaves the keys", async () => {
    await connectionStore(file).save("vercel", SECRET);
    await save({ address: address("hunter2-hunter2") });
    await post(connectionRoutes({ path: file }), "supabase-remove", {});
    expect(await kept()).toBeUndefined();
    const read = await connectionStore(file).read();
    expect(read.ok && read.keys.vercel.saved).toBe(true);
  });
});

describe("the helper's jobs from the dashboard", () => {
  const address =
    "postgresql://postgres.abcdefghijklmnopqrst:hunter2-hunter2@aws-0-eu-west-1.pooler.supabase.com:5432/postgres";
  const routes = () => connectionRoutes({ path: file, claimMs: 400 });
  const dir = () => join(dirname(file), "supabase");
  const state = (over: object) =>
    writeState(dir(), { ...freshState("abcdefghijklmnopqrst"), ...over });
  const run = (verb: string) => post(routes(), "supabase-run", { verb });

  test("needs a saved address, and a known job", async () => {
    expect((await run("setup")).body.problems[0].reason).toBe("Save the database address first.");
    expect((await run("drop")).body.status).toBe("invalid");
  });

  test("is asked for by name alone, and said when no helper takes it", async () => {
    await post(routes(), "supabase-save", { address });
    expect((await run("setup")).body.problems[0].reason).toContain("helper is not running");
    const asked = run("copy");
    let taken = null;
    while (taken === null) {
      await Bun.sleep(5);
      taken = takeJob(dir());
    }
    expect(taken).toBe("copy");
    expect((await asked).body.value.job).toMatchObject({ verb: "copy", state: "running" });
  });

  test("keeps the address while the dashboard is online or a job runs", async () => {
    await post(routes(), "supabase-save", { address });
    state({ use: "hosted" });
    const changed = await post(routes(), "supabase-save", { address });
    expect(changed.body.problems[0].reason).toContain("Go back");
    expect((await post(routes(), "supabase-remove", {})).body.status).toBe("invalid");
    state({ job: { verb: "copy", state: "running", words: "", steps: [] } });
    expect((await post(routes(), "supabase-remove", {})).body.status).toBe("invalid");
    expect((await run("switch")).body.problems[0].reason).toBe("A step is still running.");
  });

  test("reads back the helper's state, which holds no secret", async () => {
    state({ setUp: true });
    const answer = await post(routes(), "supabase-status", {});
    expect(answer.body.value).toMatchObject({ use: "local", setUp: true, problem: null });
  });
});
