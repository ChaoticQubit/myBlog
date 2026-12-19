import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { loadEssays } from "../../content/src/load";
import { loadResume } from "../../content/src/resume";
import { loadUnfinished } from "../../content/src/unfinished";
import { EMBED_BATCH, EMBED_DIMENSIONS, EmbedError, embedAll } from "./embed";
import {
  chunk,
  collectPassages,
  essayPassages,
  MAX_PASSAGE_CHARS,
  plainText,
  projectPassages,
  revisionOf,
  unfinishedPassages,
  updatePassages,
} from "./passages";

const REPO = join(import.meta.dir, "../../..");
const FIXTURES = { MYBLOG_CONTENT: "fixtures" };
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function put(root: string, path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

function essay(slug: string, status: string, body: string, extra = ""): string {
  return `---\ntitle: "T ${slug}"\nslug: ${slug}\nsummary: "Summary of ${slug}."\nstatus: ${status}\ndate: 2026-03-04\n${extra}---\n\n${body}\n`;
}

function root(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "search-"));
  roots.push(dir);
  for (const [path, text] of Object.entries(files)) put(dir, path, text);
  return dir;
}

const fixtureEssays = () => loadEssays({ root: REPO, env: FIXTURES }).published;

describe("plain text", () => {
  test("drops tags, decodes entities last and keeps code punctuation", () => {
    const text = plainText(
      "<p>a &#x26; b</p><pre><code><span>x</span> &#x3C; <span>y</span></code></pre><p>&lt;script&gt;</p>",
    );
    expect(text).toBe("a & b\nx < y\n<script>");
  });

  test("removes control and zero width characters", () => {
    expect(plainText("<p>a\u0000b\u200bc\u0007d</p>")).toBe("abcd");
  });
});

describe("chunk", () => {
  test("keeps short text whole and cuts long text under the limit", () => {
    expect(chunk("one\n\ntwo")).toEqual(["one\n\ntwo"]);
    const long = `${"word ".repeat(1200)}`.trim();
    const parts = chunk(long);
    expect(parts.length).toBeGreaterThan(2);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(MAX_PASSAGE_CHARS);
    expect(parts.join(" ").replace(/\s+/g, " ")).toBe(long);
  });

  test("a limit below 100 trips its assertion", () => {
    expect(() => chunk("text", 50)).toThrow();
  });
});

describe("essay passages", () => {
  test("split by heading with the page's own anchors, plus intro and footnotes", async () => {
    const essays = fixtureEssays();
    const wake = essays.find((e) => e.front.slug === "where-does-an-agent-wake-up");
    expect(wake).toBeDefined();
    const passages = await essayPassages(wake as NonNullable<typeof wake>);
    expect(passages[0]).toMatchObject({
      sourceType: "essay",
      sourceId: "where-does-an-agent-wake-up",
      anchor: "",
      url: "/writing/where-does-an-agent-wake-up",
      publishedOn: "2026-12-12",
    });
    expect(passages[0]?.text).toContain("What a second worker can recover");
    const boundary = passages.find((p) => p.anchor === "a-question-for-the-boundary");
    expect(boundary?.url).toBe("/writing/where-does-an-agent-wake-up#a-question-for-the-boundary");
    expect(boundary?.text).toContain("What evidence would a worker need");
    expect(passages.find((p) => p.anchor === "footnote-label")?.text).toContain(
      "two worker processes",
    );
    expect(new Set(passages.map((p) => p.revision)).size).toBe(1);
  });

  test("a long section gets unique anchors and one url", async () => {
    const dir = root({
      "content/writing/long.md": essay("long", "published", `## Big\n\n${"word ".repeat(1200)}`),
    });
    const [item] = loadEssays({ root: dir }).published;
    const big = (await essayPassages(item as NonNullable<typeof item>)).filter((p) =>
      p.anchor.startsWith("big"),
    );
    expect(big.length).toBeGreaterThan(1);
    expect(new Set(big.map((p) => p.anchor)).size).toBe(big.length);
    expect(new Set(big.map((p) => p.url))).toEqual(new Set(["/writing/long#big"]));
  });

  test("the revision changes when the text changes and is stable otherwise", async () => {
    const a = root({ "content/writing/r.md": essay("r", "published", "Body one.") });
    const b = root({ "content/writing/r.md": essay("r", "published", "Body two.") });
    const first = loadEssays({ root: a }).published[0] as never;
    const again = loadEssays({ root: a }).published[0] as never;
    const other = loadEssays({ root: b }).published[0] as never;
    const rev = async (e: never) => (await essayPassages(e))[0]?.revision;
    expect(await rev(first)).toBe(await rev(again));
    expect(await rev(first)).not.toBe(await rev(other));
    expect(revisionOf("a", 1)).toBe(revisionOf("a", 1));
  });

  test("updates become passages at their update anchor", () => {
    const wise = fixtureEssays().find((e) => e.front.updates.length > 0);
    expect(wise).toBeDefined();
    const found = updatePassages(wise as NonNullable<typeof wise>);
    expect(found.length).toBe(wise?.front.updates.length ?? -1);
    for (const passage of found) {
      expect(passage.sourceType).toBe("update");
      expect(passage.anchor).toMatch(/^update_/);
      expect(passage.url).toBe(`/writing/${wise?.front.slug}#${passage.anchor}`);
      expect(passage.publishedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  test("a draft or withdrawn essay trips the status assertion", async () => {
    const dir = root({
      "content/writing/d.md": essay("d", "draft", "Draft text."),
      "content/writing/w.md": essay("w", "withdrawn", "Withdrawn text."),
    });
    const all = loadEssays({ root: dir });
    expect(all.published).toEqual([]);
    const loose = (status: string) => ({
      front: { ...fixtureEssays()[0]?.front, status },
      body: "x",
      file: "x.md",
    });
    await expect(essayPassages(loose("draft") as never)).rejects.toThrow();
    await expect(essayPassages(loose("withdrawn") as never)).rejects.toThrow();
    expect(() => updatePassages(loose("draft") as never)).toThrow();
  });
});

describe("other sources", () => {
  test("unfinished notes: published ones only, hidden ones refused", () => {
    const set = loadUnfinished({ root: REPO, env: FIXTURES });
    expect(set.published.length).toBeGreaterThan(0);
    const passages = set.published.flatMap(unfinishedPassages);
    for (const passage of passages) {
      expect(passage.url).toBe(`/unfinished#${passage.anchor.split("~")[0]}`);
    }
    const hidden = { ...set.published[0], front: { ...set.published[0]?.front, published: false } };
    expect(() => unfinishedPassages(hidden as never)).toThrow();
  });

  test("résumé passages carry evidence labels, never evidence addresses", () => {
    const resume = loadResume({ root: REPO, env: FIXTURES });
    expect(resume).toBeDefined();
    return collectPassages({ essays: [], unfinished: [], resume, projects: [] }).then((all) => {
      expect(all.length).toBeGreaterThan(0);
      for (const passage of all) {
        expect(passage.sourceType).toBe("resume");
        expect(passage.url).toMatch(/^\/resume#resume-(role|education|project|skill)$/);
        expect(passage.text).not.toContain("/writing/where-does-an-agent-wake-up");
      }
      expect(all.map((p) => p.text).join("\n")).toContain("Sample essay");
    });
  });

  test("a project becomes one passage at its page", () => {
    const [passage, ...rest] = projectPassages({
      slug: "sample",
      title: "Sample project",
      summary: "A summary.",
      description: null,
      language: "Rust",
      topics: ["queue", "workers"],
    });
    expect(rest).toEqual([]);
    expect(passage).toMatchObject({ sourceType: "project", url: "/projects/sample", anchor: "" });
    expect(passage?.text).toContain("queue, workers");
  });

  test("two passages with one key trip the uniqueness assertion", async () => {
    const dup = projectPassages({
      slug: "a",
      title: "A",
      summary: "s",
      description: null,
      language: null,
      topics: null,
    });
    const project = {
      slug: "a",
      title: "A",
      summary: "s",
      description: null,
      language: null,
      topics: null,
    };
    await expect(
      collectPassages({ essays: [], unfinished: [], projects: [project, project] }),
    ).rejects.toThrow();
    expect(dup.length).toBe(1);
  });
});

describe("no unpublished text", () => {
  test("sentinels in a draft, a withdrawn essay and a hidden note never reach a passage", async () => {
    const dir = root({
      "content/writing/pub.md": essay("pub", "published", "Public body."),
      "content/writing/dra.md": essay("dra", "draft", "SENTINEL_DRAFT_TEXT"),
      "content/writing/wit.md": essay("wit", "withdrawn", "SENTINEL_WITHDRAWN_TEXT"),
      "content/unfinished/shown.md":
        "---\ntitle: Shown\nslug: shown\nquestion: Why?\nstatus: paused\nlast_touched: 2026-01-02\npublished: true\n---\n\nShown body.\n",
      "content/unfinished/hidden.md":
        "---\ntitle: Hidden\nslug: hidden\nquestion: SENTINEL_HIDDEN_QUESTION\nstatus: paused\nlast_touched: 2026-01-02\npublished: false\n---\n\nSENTINEL_HIDDEN_TEXT\n",
    });
    const all = await collectPassages({
      essays: loadEssays({ root: dir }).published,
      unfinished: loadUnfinished({ root: dir }).published,
      projects: [],
    });
    const dump = JSON.stringify(all);
    expect(dump).toContain("Public body.");
    expect(dump).toContain("Shown body.");
    expect(dump).not.toContain("SENTINEL");
    expect(dump).not.toContain("dra");
    expect(dump).not.toContain('"wit"');
  });
});

describe("embed client", () => {
  type Seen = { size: number; secret: string | null; path: string };
  let server: ReturnType<typeof Bun.serve> | undefined;
  afterEach(() => void server?.stop(true));

  function serve(handler: (body: { input: string[] }, seen: Seen) => Response | Promise<Response>) {
    const seen: Seen[] = [];
    server = Bun.serve({
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as { input: string[] };
        const note = {
          size: body.input.length,
          secret: request.headers.get("x-embed-secret"),
          path: new URL(request.url).pathname,
        };
        seen.push(note);
        return handler(body, note);
      },
    });
    return { url: `http://127.0.0.1:${server.port}`, seen };
  }

  const vectors = (n: number) =>
    Response.json({
      embeddings: Array.from({ length: n }, () => Array(EMBED_DIMENSIONS).fill(0.5)),
    });

  test("sends 64 at a time to /embed with the secret header and keeps order", async () => {
    const { url, seen } = serve((body) => vectors(body.input.length));
    const out = await embedAll(
      Array.from({ length: 130 }, (_, i) => `text ${i}`),
      { url, secret: "s3" },
    );
    expect(out.length).toBe(130);
    expect(seen.map((s) => s.size)).toEqual([EMBED_BATCH, EMBED_BATCH, 2]);
    expect(new Set(seen.map((s) => s.secret))).toEqual(new Set(["s3"]));
    expect(new Set(seen.map((s) => s.path))).toEqual(new Set(["/embed"]));
  });

  test("a refusal, a short answer, a wrong width and a timeout all raise EmbedError without the secret", async () => {
    const secret = "very-secret-value";
    const bad = [
      serve(() => Response.json({ error: "no" }, { status: 401 })),
      serve((body) => vectors(body.input.length - 1)),
      serve((body) => Response.json({ embeddings: body.input.map(() => [1, 2, 3]) })),
      serve(() => new Promise<Response>(() => {})),
    ];
    for (const [index, { url }] of bad.entries()) {
      const error = await embedAll(["a"], {
        url,
        secret,
        timeoutMs: index === 3 ? 100 : 5000,
      }).catch((e) => e);
      expect(error).toBeInstanceOf(EmbedError);
      expect(String(error.message)).not.toContain(secret);
      expect(String(error.message)).not.toContain(url);
    }
  });

  test("a bad address or an empty secret is refused before any request", async () => {
    await expect(embedAll(["a"], { url: "ftp://x", secret: "s" })).rejects.toBeInstanceOf(
      EmbedError,
    );
    await expect(embedAll(["a"], { url: "not a url", secret: "s" })).rejects.toBeInstanceOf(
      EmbedError,
    );
    await expect(embedAll(["a"], { url: "http://127.0.0.1:1", secret: "" })).rejects.toBeInstanceOf(
      EmbedError,
    );
  });

  test("an input over 8000 characters trips the assertion", async () => {
    await expect(
      embedAll(["x".repeat(8001)], { url: "http://127.0.0.1:1", secret: "s" }),
    ).rejects.toThrow();
  });
});
