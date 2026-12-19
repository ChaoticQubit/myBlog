import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { parsePin, type Sha, type SourcePin } from "./pin";
import { resolveRef, verifyPin } from "./resolve";

const OLD = "a".repeat(40) as Sha;
const NEW = "b".repeat(40) as Sha;
const BLOB = "c".repeat(40);
const CODE = ["one", "two", "three", "four", "five"].join("\n");
const README = "# Title\n\nsecond\nthird\n";
const UNICODE_PATH = "docs/caf\u00e9/\u65e5\u672c\u8a9e.txt";

type Files = Record<string, string | Uint8Array>;
type Fake = {
  commits: Record<string, Files>;
  refs: Record<string, string>;
  blobs: Set<string>;
  failContents: number | "hang" | null;
  failCommit: number | "hang" | null;
  seen: { url: string; authorization: string | null }[];
};

const fake: Fake = {
  commits: {},
  refs: {},
  blobs: new Set(),
  failContents: null,
  failCommit: null,
  seen: [],
};

function reset(): void {
  fake.commits = {
    [OLD]: {
      "src/code.rs": CODE,
      "README.md": README,
      [UNICODE_PATH]: "alpha\nbeta\n",
      "bin/blob.dat": new Uint8Array([0x61, 0x00, 0x62]),
      "bin/latin1.txt": new Uint8Array([0xff, 0xfe, 0x0a]),
      "big.txt": "x".repeat(1_100_000),
      "empty.txt": "",
    },
    [NEW]: { "src/code.rs": "moved\n" },
  };
  fake.refs = { main: NEW, "heads/main": NEW, "heads/feat/x": OLD, "tags/v1": OLD };
  fake.blobs = new Set([BLOB]);
  fake.failContents = null;
  fake.failCommit = null;
  fake.seen = [];
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function hang(): Promise<Response> {
  return new Promise<Response>(() => {});
}

function commitRoute(ref: string): Response | Promise<Response> {
  if (fake.failCommit === "hang") return hang();
  if (fake.failCommit !== null) return json({ message: "denied" }, fake.failCommit);
  const sha = fake.refs[ref] ?? (fake.commits[ref] === undefined ? undefined : ref);
  if (sha !== undefined) return json({ sha });
  if (fake.blobs.has(ref)) return json({ message: "No commit found for SHA" }, 422);
  return json({ message: "Not Found" }, 404);
}

function contentsRoute(path: string, ref: string): Response | Promise<Response> {
  if (fake.failContents === "hang") return hang();
  if (fake.failContents !== null) return json({ message: "denied" }, fake.failContents);
  const files = fake.commits[ref];
  if (files === undefined) return json({ message: "No commit found for the ref" }, 404);
  const file = files[path];
  if (file === undefined) {
    const isDir = Object.keys(files).some((name) => name.startsWith(`${path}/`));
    return isDir ? json([{ type: "file", name: "x" }]) : json({ message: "Not Found" }, 404);
  }
  const bytes = typeof file === "string" ? new TextEncoder().encode(file) : file;
  if (bytes.length > 1_000_000) {
    return json({ type: "file", size: bytes.length, encoding: "none", content: "" });
  }
  return json({
    type: "file",
    size: bytes.length,
    encoding: "base64",
    content: Buffer.from(bytes).toString("base64"),
  });
}

let server: ReturnType<typeof Bun.serve>;
let baseUrl = "";

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      fake.seen.push({
        url: request.url,
        authorization: request.headers.get("authorization"),
      });
      const url = new URL(request.url);
      const commit = /^\/repos\/([^/]+)\/([^/]+)\/commits\/(.+)$/.exec(url.pathname);
      if (commit !== null) return commitRoute(decodeURIComponent(commit[3] ?? ""));
      const contents = /^\/repos\/([^/]+)\/([^/]+)\/contents\/(.+)$/.exec(url.pathname);
      if (contents !== null) {
        const path = (contents[3] ?? "").split("/").map(decodeURIComponent).join("/");
        return contentsRoute(path, url.searchParams.get("ref") ?? "");
      }
      return json({ message: "Not Found" }, 404);
    },
  });
  baseUrl = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
  server.stop(true);
});

beforeEach(reset);

function pin(overrides: Record<string, unknown> = {}): SourcePin {
  return parsePin({
    id: "p",
    owner: "octo",
    repo: "repo",
    commit: OLD,
    path: "src/code.rs",
    lines: { start: 2, end: 4 },
    label: "label",
    primary: true,
    ...overrides,
  });
}

const options = () => ({ baseUrl, timeoutMs: 400 });

describe("resolveRef", () => {
  test("resolves a branch to the full commit SHA", async () => {
    expect(await resolveRef("octo", "repo", "main", options())).toEqual({
      status: "resolved",
      sha: NEW,
    });
  });

  test("resolves a slashy branch through an explicit heads selector", async () => {
    expect(await resolveRef("octo", "repo", "heads/feat/x", options())).toEqual({
      status: "resolved",
      sha: OLD,
    });
    const path = new URL(fake.seen.at(-1)?.url ?? "").pathname;
    expect(path).toBe("/repos/octo/repo/commits/heads/feat/x");
  });

  test("rejects a bare slashy name and traversal as ambiguous", async () => {
    for (const ref of ["feat/x", "heads/../x", "", "a b", "x\\y", "heads//x", "/main"]) {
      const out = await resolveRef("octo", "repo", ref, options());
      expect(out.status).toBe("invalid");
    }
    expect(fake.seen).toHaveLength(0);
  });

  test("resolves a tag and a full SHA to the same commit", async () => {
    expect(await resolveRef("octo", "repo", "tags/v1", options())).toEqual({
      status: "resolved",
      sha: OLD,
    });
    expect(await resolveRef("octo", "repo", OLD, options())).toEqual({
      status: "resolved",
      sha: OLD,
    });
  });

  test("never accepts a blob hash as a commit", async () => {
    const out = await resolveRef("octo", "repo", BLOB, options());
    expect(out.status).toBe("invalid");
  });

  test("rejects a response whose sha is not 40 lowercase hex", async () => {
    fake.refs.weird = "ABC";
    const out = await resolveRef("octo", "repo", "weird", options());
    expect(out.status).toBe("invalid");
  });
});

describe("verifyPin", () => {
  test("verifies a multi-line range at the captured commit", async () => {
    const out = await verifyPin(pin(), options());
    expect(out.status).toBe("verified");
    if (out.status !== "verified") return;
    expect(out.commit).toBe(OLD);
    expect(out.lineCount).toBe(5);
    expect(out.url).toBe(`https://github.com/octo/repo/blob/${OLD}/src/code.rs#L2-L4`);
  });

  test("verifies a one-line citation", async () => {
    const out = await verifyPin(pin({ lines: { start: 5, end: 5 } }), options());
    expect(out.status).toBe("verified");
    if (out.status === "verified") expect(out.url.endsWith("#L5")).toBe(true);
  });

  test("verifies a file-only pin", async () => {
    const out = await verifyPin(pin({ lines: undefined }), options());
    expect(out.status).toBe("verified");
  });

  test("rejects a range past the real last line", async () => {
    const out = await verifyPin(pin({ lines: { start: 4, end: 6 } }), options());
    expect(out.status).toBe("invalid");
  });

  test("ignores the trailing newline when counting lines", async () => {
    const ok = await verifyPin(pin({ path: "README.md", lines: { start: 3, end: 4 } }), options());
    expect(ok.status).toBe("verified");
    const bad = await verifyPin(pin({ path: "README.md", lines: { start: 4, end: 5 } }), options());
    expect(bad.status).toBe("invalid");
  });

  test("a range on an empty file is invalid but a file-only pin is fine", async () => {
    expect((await verifyPin(pin({ path: "empty.txt" }), options())).status).toBe("invalid");
    expect((await verifyPin(pin({ path: "empty.txt", lines: undefined }), options())).status).toBe(
      "verified",
    );
  });

  test("verifies a Unicode path and encodes each segment on the wire", async () => {
    const out = await verifyPin(
      pin({ path: UNICODE_PATH, lines: { start: 1, end: 2 } }),
      options(),
    );
    expect(out.status).toBe("verified");
    const wire = fake.seen.map((r) => new URL(r.url).pathname);
    expect(wire).toContain(
      "/repos/octo/repo/contents/docs/caf%C3%A9/%E6%97%A5%E6%9C%AC%E8%AA%9E.txt",
    );
  });

  test("derives the Markdown plain-view URL", async () => {
    const out = await verifyPin(pin({ path: "README.md", lines: { start: 2, end: 3 } }), options());
    expect(out.status).toBe("verified");
    if (out.status === "verified") {
      expect(out.url).toBe(`https://github.com/octo/repo/blob/${OLD}/README.md?plain=1#L2-L3`);
    }
  });

  test("rejects a blob hash used as the pin commit", async () => {
    const out = await verifyPin(pin({ commit: BLOB }), options());
    expect(out.status).toBe("invalid");
  });

  test("rejects a missing file at a real commit and a directory", async () => {
    expect((await verifyPin(pin({ path: "nope.rs", lines: undefined }), options())).status).toBe(
      "invalid",
    );
    expect((await verifyPin(pin({ path: "src", lines: undefined }), options())).status).toBe(
      "invalid",
    );
  });

  test("rejects binary, non-UTF-8 and oversized files", async () => {
    for (const path of ["bin/blob.dat", "bin/latin1.txt", "big.txt"]) {
      const out = await verifyPin(pin({ path, lines: undefined }), options());
      expect(out.status).toBe("invalid");
    }
  });

  test("a branch that moved does not change a captured pin", async () => {
    const moved = await resolveRef("octo", "repo", "main", options());
    expect(moved).toEqual({ status: "resolved", sha: NEW });
    const out = await verifyPin(pin(), options());
    expect(out.status).toBe("verified");
    if (out.status === "verified") expect(out.commit).toBe(OLD);
    const contentCalls = fake.seen.filter((r) => r.url.includes("/contents/"));
    for (const call of contentCalls) expect(new URL(call.url).searchParams.get("ref")).toBe(OLD);
  });

  test("a vanished commit is unavailable, not silently replaced by a branch", async () => {
    delete fake.commits[OLD];
    const out = await verifyPin(pin(), options());
    expect(out.status).toBe("unavailable");
    expect(fake.seen.some((r) => r.url.includes("ref=main"))).toBe(false);
  });
});

describe("unavailable sources never throw", () => {
  test("403 on contents", async () => {
    fake.failContents = 403;
    const out = await verifyPin(pin(), options());
    expect(out.status).toBe("unavailable");
  });

  test("404 on the commit", async () => {
    fake.failCommit = 404;
    const out = await verifyPin(pin(), options());
    expect(out.status).toBe("unavailable");
  });

  test("500 on contents", async () => {
    fake.failContents = 500;
    expect((await verifyPin(pin(), options())).status).toBe("unavailable");
  });

  test("timeout on the commit and on contents", async () => {
    fake.failCommit = "hang";
    expect((await verifyPin(pin(), options())).status).toBe("unavailable");
    fake.failCommit = null;
    fake.failContents = "hang";
    expect((await verifyPin(pin(), options())).status).toBe("unavailable");
  });

  test("a refused connection is unavailable", async () => {
    const out = await verifyPin(pin(), { baseUrl: "http://127.0.0.1:1", timeoutMs: 400 });
    expect(out.status).toBe("unavailable");
  });

  test("a resolveRef 403 is unavailable", async () => {
    fake.failCommit = 403;
    expect((await resolveRef("octo", "repo", "main", options())).status).toBe("unavailable");
  });

  test("the reason never echoes remote text", async () => {
    fake.failContents = 403;
    const out = await verifyPin(pin(), options());
    if (out.status === "verified") throw new Error("expected a failure");
    expect(out.reason).not.toContain("denied");
  });
});

describe("transport rules", () => {
  test("sends the token only when given and never in a reason", async () => {
    await verifyPin(pin(), { ...options(), token: "ghp_secret" });
    expect(fake.seen.every((r) => r.authorization === "Bearer ghp_secret")).toBe(true);
    fake.seen = [];
    await verifyPin(pin(), { ...options(), token: "" });
    expect(fake.seen.every((r) => r.authorization === null)).toBe(true);
    fake.failContents = 403;
    const out = await verifyPin(pin(), { ...options(), token: "ghp_secret" });
    if (out.status !== "verified") expect(out.reason).not.toContain("ghp_secret");
  });

  test("refuses a base URL that is not api.github.com or loopback", async () => {
    for (const bad of [
      "http://api.github.com",
      "https://evil.example",
      "https://api.github.com.evil.example",
      "ftp://127.0.0.1",
      "not a url",
    ]) {
      const out = await verifyPin(pin(), { baseUrl: bad, timeoutMs: 200 });
      expect(out.status).toBe("invalid");
    }
  });

  test("does not follow redirects", async () => {
    const redirector = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(null, { status: 301, headers: { location: `${baseUrl}/x` } }),
    });
    const out = await verifyPin(pin(), {
      baseUrl: `http://127.0.0.1:${redirector.port}`,
      timeoutMs: 400,
    });
    redirector.stop(true);
    expect(out.status).toBe("unavailable");
    expect(fake.seen).toHaveLength(0);
  });
});

describe.skipIf(process.env.PINS_LIVE !== "1")("live GitHub", () => {
  test("verifies the restart fixture pin", async () => {
    const live = parsePin({
      id: "restart-worker",
      owner: "ChaoticQubit",
      repo: "troupekit",
      commit: "530398b55ea0a82d34f536fed7d9ca768bbbf490",
      path: "crates/troupekit/examples/kill_resume.rs",
      lines: { start: 180, end: 186 },
      label: "Stop the first worker and start the second",
      primary: true,
    });
    const out = await verifyPin(live);
    console.log(JSON.stringify(out));
    expect(out.status).toBe("verified");
  }, 30_000);
});
