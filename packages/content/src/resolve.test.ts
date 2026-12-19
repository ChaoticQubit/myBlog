import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { parsePin, type Sha, type SourcePin } from "./pin";
import { resolveRef, verifyPin } from "./resolve";

const OLD = "a".repeat(40) as Sha;
const NEW = "b".repeat(40) as Sha;
const BLOB = "c".repeat(40);
const CODE = ["one", "two", "three", "four", "five"].join("\n");
const README = "# Title\n\nsecond\nthird\n";
const REPO_ID = 4242;
const UNICODE_PATH = "docs/caf\u00e9/\u65e5\u672c\u8a9e.txt";

type Files = Record<string, string | Uint8Array>;
type Fake = {
  commits: Record<string, Files>;
  refs: Record<string, string>;
  blobs: Set<string>;
  failContents: number | "hang" | null;
  failCommit: number | "hang" | null;
  repo: { id: number; private: boolean; visibility: string; default_branch: string };
  offDefault: Set<string>;
  shaOverride: Record<string, string>;
  seen: { url: string; authorization: string | null }[];
};

const fake: Fake = {
  commits: {},
  refs: {},
  blobs: new Set(),
  failContents: null,
  failCommit: null,
  repo: { id: REPO_ID, private: false, visibility: "public", default_branch: "main" },
  offDefault: new Set(),
  shaOverride: {},
  seen: [],
};

function blobSha(bytes: Uint8Array): string {
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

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
  fake.repo = { id: REPO_ID, private: false, visibility: "public", default_branch: "main" };
  fake.offDefault = new Set();
  fake.shaOverride = {};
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
    sha: fake.shaOverride[path] ?? blobSha(bytes),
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
      if (/^\/repos\/[^/]+\/[^/]+$/.test(url.pathname)) return json(fake.repo);
      const compare = /^\/repos\/[^/]+\/[^/]+\/compare\/(.+)\.\.\.(.+)$/.exec(url.pathname);
      if (compare !== null) {
        const head = decodeURIComponent(compare[2] ?? "");
        if (fake.offDefault.has(head)) return json({ status: "diverged" });
        return json({
          status: head === fake.refs[fake.repo.default_branch] ? "identical" : "behind",
        });
      }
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
      repositoryId: REPO_ID,
    });
  });

  test("resolves a slashy branch through an explicit heads selector", async () => {
    expect(await resolveRef("octo", "repo", "heads/feat/x", options())).toEqual({
      status: "resolved",
      sha: OLD,
      repositoryId: REPO_ID,
    });
    const paths = fake.seen.map((r) => new URL(r.url).pathname);
    expect(paths).toContain("/repos/octo/repo/commits/heads/feat/x");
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
      repositoryId: REPO_ID,
    });
    expect(await resolveRef("octo", "repo", OLD, options())).toEqual({
      status: "resolved",
      sha: OLD,
      repositoryId: REPO_ID,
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
    expect(out.repositoryId).toBe(REPO_ID);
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
    expect(moved).toEqual({ status: "resolved", sha: NEW, repositoryId: REPO_ID });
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

describe("repository provenance", () => {
  const FORK = "d".repeat(40) as Sha;

  test("a commit that exists only in a fork is invalid", async () => {
    fake.commits[FORK] = { "src/code.rs": CODE };
    fake.offDefault.add(FORK);
    const out = await verifyPin(pin({ commit: FORK }), options());
    expect(out).toEqual({ status: "invalid", reason: "commit not on the default branch" });
  });

  test("a commit on a non-default branch is invalid, also through resolveRef", async () => {
    fake.offDefault.add(OLD);
    fake.refs[OLD.slice(0, 7)] = OLD;
    expect((await verifyPin(pin(), options())).status).toBe("invalid");
    expect((await resolveRef("octo", "repo", "heads/feat/x", options())).status).toBe("invalid");
    expect((await resolveRef("octo", "repo", OLD.slice(0, 7), options())).status).toBe("invalid");
  });

  test("the compare call names the default branch and the commit", async () => {
    fake.repo.default_branch = "release/1.x";
    fake.refs["release/1.x"] = NEW;
    await verifyPin(pin(), options());
    const paths = fake.seen.map((r) => new URL(r.url).pathname);
    expect(paths).toContain(`/repos/octo/repo/compare/release/1.x...${OLD}`);
  });

  test("a private repository is invalid, even with a token", async () => {
    fake.repo.private = true;
    fake.repo.visibility = "private";
    const out = await verifyPin(pin(), { ...options(), token: "ghp_secret" });
    expect(out).toEqual({ status: "invalid", reason: "repository is not public" });
    fake.repo = { ...fake.repo, private: false, visibility: "internal" };
    expect((await verifyPin(pin(), options())).status).toBe("invalid");
  });

  test("a repository response without an id or default branch is unavailable", async () => {
    fake.repo = { ...fake.repo, id: 0 };
    expect((await verifyPin(pin(), options())).status).toBe("unavailable");
    fake.repo = { ...fake.repo, id: REPO_ID, default_branch: "" };
    expect((await verifyPin(pin(), options())).status).toBe("unavailable");
  });

  test("a symlink, whose body is the target under the link blob sha, is invalid", async () => {
    fake.commits[OLD] = { ...fake.commits[OLD], "link.rs": CODE };
    fake.shaOverride["link.rs"] = blobSha(new TextEncoder().encode("src/code.rs"));
    const out = await verifyPin(pin({ path: "link.rs", lines: undefined }), options());
    expect(out).toEqual({ status: "invalid", reason: "path is not a regular file" });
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
  test("never sends a token to a loopback base, given or from the environment", async () => {
    await verifyPin(pin(), { ...options(), token: "ghp_secret" });
    expect(fake.seen.length).toBeGreaterThan(0);
    expect(fake.seen.every((r) => r.authorization === null)).toBe(true);
    const saved = process.env.GITHUB_TOKEN;
    process.env.GITHUB_TOKEN = "ENV-TOKEN-VALUE";
    try {
      fake.seen = [];
      await verifyPin(pin(), options());
      expect(fake.seen.every((r) => r.authorization === null)).toBe(true);
    } finally {
      if (saved === undefined) delete process.env.GITHUB_TOKEN;
      else process.env.GITHUB_TOKEN = saved;
    }
  });

  test("sends the token to api.github.com only, and never in a reason", async () => {
    const realFetch = globalThis.fetch;
    const sent: { url: string; authorization: string | null }[] = [];
    globalThis.fetch = (async (input: Request | string | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      sent.push({ url: String(input), authorization: headers.get("authorization") });
      return new Response("{}", { status: 403 });
    }) as typeof fetch;
    try {
      const out = await verifyPin(pin(), { token: "ghp_secret", timeoutMs: 400 });
      expect(sent.length).toBeGreaterThan(0);
      for (const call of sent) {
        expect(call.url.startsWith("https://api.github.com/")).toBe(true);
        expect(call.authorization).toBe("Bearer ghp_secret");
      }
      if (out.status !== "verified") expect(out.reason).not.toContain("ghp_secret");
      sent.length = 0;
      await verifyPin(pin(), { token: "", timeoutMs: 400 });
      expect(sent.every((c) => c.authorization === null)).toBe(true);
    } finally {
      globalThis.fetch = realFetch;
    }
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
    if (out.status === "verified") expect(out.repositoryId).toBeGreaterThan(0);
  }, 30_000);

  test("rejects a fork-only commit named under the upstream repository", async () => {
    const forkOnly = parsePin({
      id: "fork",
      owner: "octocat",
      repo: "Spoon-Knife",
      commit: "09ddfda7218b65386569afa48546b7dbd0b0fa0b",
      path: "t.txt",
      lines: { start: 1, end: 1 },
      label: "fork commit",
      primary: false,
    });
    const out = await verifyPin(forkOnly);
    console.log(JSON.stringify(out));
    expect(out.status).toBe("invalid");
    const short = await resolveRef("octocat", "Spoon-Knife", "09ddfda");
    console.log(JSON.stringify(short));
    expect(short.status).toBe("invalid");
  }, 30_000);

  test("rejects a symlink path", async () => {
    const link = parsePin({
      id: "link",
      owner: "python",
      repo: "cpython",
      commit: "15127ca74f5ccb458382a539979896c88fc92340",
      path: "Misc/mypy/token.py",
      lines: { start: 60, end: 70 },
      label: "symlink",
      primary: false,
    });
    const out = await verifyPin(link);
    console.log(JSON.stringify(out));
    expect(out.status).toBe("invalid");
  }, 30_000);
});
