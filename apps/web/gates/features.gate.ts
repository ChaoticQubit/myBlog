import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { FEATURE_IDS, FEATURES, type FeatureId, featureOf } from "@myblog/site/features";
import { type Browser, expect, test } from "@playwright/test";
import { MARK, PRIVATE } from "./marks";

const APP = process.cwd();
const PORT = 3110;
const BASE = `http://localhost:${PORT}`;
/** The released site's own address, which the served robots.txt states. */
let origin = "";
const WRITING_ARTICLE = "/writing/where-does-an-agent-wake-up";

/**
 * What each feature puts on the public site: its content mark, or nothing it owns. `unbuilt`
 * features have no page and no API yet, so nothing may differ whether they are on or off.
 */
const OWNS: Readonly<Record<FeatureId, { readonly marks: readonly string[] } | "unbuilt">> = {
  writing: { marks: [MARK.writing] },
  unfinished: { marks: [MARK.unfinished] },
  projects: { marks: [MARK.projects] },
  shelf: { marks: [MARK.shelf, MARK.session] },
  resume: { marks: [MARK.resume] },
  chat: { marks: [MARK.chat] },
  search: { marks: [] },
  contact: { marks: [MARK.contact] },
  contact_form: "unbuilt",
  rss: { marks: [] },
  stats: "unbuilt",
  comments: "unbuilt",
  newsletter: "unbuilt",
};

/** The marks that sit in text search indexes, so each must be found while everything is on. */
const INDEXED: readonly string[] = [
  MARK.writing,
  MARK.unfinished,
  MARK.projects,
  MARK.shelf,
  MARK.resume,
];

const UNBUILT = FEATURE_IDS.filter((id) => OWNS[id] === "unbuilt");

/** A feature cannot stay on once something it needs is off, so those go off with it. */
function withDependants(off: readonly FeatureId[]): FeatureId[] {
  const next = FEATURE_IDS.filter(
    (id) => off.includes(id) || FEATURES[id].needs.some((need) => off.includes(need)),
  );
  return next.length === off.length ? next : withDependants(next);
}

type Variant = { readonly name: string; readonly off: readonly FeatureId[] };

const VARIANTS: readonly Variant[] = [
  { name: "everything on", off: [] },
  { name: "unbuilt off", off: UNBUILT },
  ...FEATURE_IDS.filter((id) => OWNS[id] !== "unbuilt").map((id) => ({
    name: `${id} off`,
    off: withDependants([id]),
  })),
  { name: "launch: chat and unfinished off", off: ["chat", "unfinished", ...UNBUILT] },
];

const seed = (...args: string[]) =>
  execFileSync("bun", ["gates/seed.ts", ...args], { encoding: "utf8" })
    .trim()
    .split("\n")
    .at(-1) ?? "";

function build(reader: string): void {
  execFileSync("bun", ["run", "build"], {
    env: { ...process.env, MYBLOG_SITE: "live", DATABASE_URL_WEB_READER: reader },
    stdio: "pipe",
  });
}

async function serve(reader: string): Promise<ChildProcess> {
  const server = spawn("bun", ["--bun", "next", "start", "-p", String(PORT)], {
    env: {
      ...process.env,
      DATABASE_URL_WEB_READER: reader,
      EMBED_URL: "",
      EMBED_SECRET: "",
      MYBLOG_E2E_FAKE_CHAT: "1",
    },
    stdio: "ignore",
    detached: true,
  });
  await expect
    .poll(
      () =>
        fetch(`${BASE}/robots.txt`).then(
          (reply) => reply.status,
          () => 0,
        ),
      { timeout: 60_000 },
    )
    .toBe(200);
  origin = /^Host: (\S+)$/m.exec((await get("/robots.txt")).body)?.[1] ?? "";
  assert.match(origin, /^https:\/\//, "robots.txt names the site's address");
  return server;
}

async function stop(server: ChildProcess): Promise<void> {
  assert.ok(server.pid !== undefined, "the server started");
  process.kill(-server.pid, "SIGKILL");
  await expect
    .poll(() =>
      fetch(`${BASE}/robots.txt`).then(
        () => "up",
        () => "down",
      ),
    )
    .toBe("down");
}

/** The path of this site an address names, or undefined when it leads elsewhere. */
function pathOf(address: string): string | undefined {
  assert.ok(origin !== "", "the server has said its address");
  const local = address.startsWith(origin) ? address.slice(origin.length) || "/" : address;
  if (!local.startsWith("/") || local.startsWith("//")) return undefined;
  return new URL(local.replaceAll("&amp;", "&"), origin).pathname;
}

const ADDRESSES = [
  /(?:href|src|content|action)="([^"]*)"/g,
  /"(?:href|url|src)":"([^"]*)"/g,
  /<(?:loc|link|guid[^>]*)>([^<]*)</g,
];

const linksIn = (body: string): string[] =>
  ADDRESSES.flatMap((pattern) => [...body.matchAll(pattern)])
    .flatMap((match) => pathOf(match[1] ?? "") ?? [])
    .filter((path) => !path.startsWith("/_next/"));

type Page = { readonly status: number; readonly body: string; readonly flight: string };

const get = async (path: string, headers: Record<string, string> = {}) => {
  const reply = await fetch(`${BASE}${path}`, { redirect: "manual", headers });
  return { status: reply.status, body: await reply.text() };
};

/** Every address the served site leads to, from its home page, sitemap, feed and known pages. */
async function crawl(start: readonly string[]): Promise<Map<string, Page>> {
  const found = new Map<string, Page>();
  const queue = [...start];
  while (queue.length > 0) {
    const path = queue.pop() as string;
    if (found.has(path)) continue;
    const reply = await get(path);
    const isPage = reply.status === 200 && reply.body.startsWith("<!DOCTYPE html>");
    const flight = isPage ? (await get(path, { RSC: "1" })).body : "";
    found.set(path, { ...reply, flight });
    if (reply.status === 200) queue.push(...linksIn(reply.body));
  }
  return found;
}

const START = [
  "/",
  "/about",
  "/privacy",
  "/sitemap.xml",
  "/robots.txt",
  ...FEATURE_IDS.flatMap((id) => FEATURES[id].routes).filter((route) => !route.startsWith("/api/")),
];

async function search(term: string) {
  const reply = await get(`/api/search?q=${encodeURIComponent(term)}`);
  return { ...reply, text: reply.body };
}

let visitor = 0;
async function chat(question: string) {
  visitor += 1;
  const reply = await fetch(`${BASE}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": `192.0.2.${visitor}` },
    body: JSON.stringify({ question }),
  });
  return { status: reply.status, text: await reply.text() };
}

async function filesUnder(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(folder, entry.name);
      if (entry.name === "cache" && folder.endsWith(".next")) return [];
      return entry.isDirectory() ? filesUnder(path) : entry.isFile() ? [path] : [];
    }),
  );
  return nested.flat();
}

/** Which of these words some file of the build output holds. */
async function inBuild(words: readonly string[]): Promise<string[]> {
  const files = (
    await Promise.all([".next", "public", ".site"].map((folder) => filesUnder(join(APP, folder))))
  ).flat();
  expect(files.length, "the build wrote its output").toBeGreaterThan(20);
  const found = new Set<string>();
  for (const file of files) {
    const bytes = await readFile(file);
    for (const word of words) if (bytes.includes(word)) found.add(`${word} in ${file}`);
  }
  return [...found].sort();
}

/** The links and controls a visitor only sees once a script has run. */
async function widgets(browser: Browser) {
  const page = await browser.newPage({ baseURL: BASE });
  try {
    await page.goto("/");
    const searchButtons = await page.getByRole("button", { name: /^Search/ }).count();
    const launcher = page.locator(".persona-launcher");
    const launchers = await launcher.count();
    const links: string[] = [];
    let text = "";
    const panel = page.locator("#persona-panel");
    const collect = async () => {
      for (const link of await panel.getByRole("link").all()) {
        links.push((await link.getAttribute("href")) ?? "");
      }
    };
    if (launchers > 0) {
      await launcher.click();
      await expect(panel).toBeVisible();
      await collect();
      text = await panel.innerText();
    }
    const notice: string[] = [];
    if (launchers > 0) {
      await panel.getByLabel("Your question").fill("sample-down");
      await panel.getByRole("button", { name: "Send" }).click();
      await expect(panel.locator(".persona-notice")).toBeVisible();
      for (const link of await panel.locator(".persona-notice").getByRole("link").all()) {
        notice.push((await link.getAttribute("href")) ?? "");
      }
      await collect();
    }
    return { searchButtons, launchers, links, notice, text };
  } finally {
    await page.close();
  }
}

const visible = (html: string) =>
  html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, "").replace(/<link\b[^>]*>/g, "");

test("a feature that is switched off is gone from the released site", async ({ browser }) => {
  test.setTimeout(1_200_000);
  expect(Object.keys(OWNS).sort()).toEqual([...FEATURE_IDS].sort());
  seed("create");
  const known = new Set<string>(START);
  const shown = new Map<string, string>();

  for (const { name, off } of VARIANTS) {
    await test.step(name, async () => {
      const began = Date.now();
      const reader = seed("switch", JSON.stringify(off));
      build(reader);
      const built = Date.now() - began;
      const server = await serve(reader);
      try {
        const gone = (path: string) => {
          const owner = featureOf(path);
          return owner !== undefined && off.includes(owner);
        };
        const pages = await crawl(off.length === 0 ? START : [...known]);
        if (off.length === 0) for (const path of pages.keys()) known.add(path);
        const corpus: string[] = [];

        for (const [path, { status, body, flight }] of pages) {
          if (gone(path)) {
            expect.soft(status, `${name}: ${path} answers 404`).toBe(404);
          }
          if (status !== 200) continue;
          corpus.push(body, flight);
          expect
            .soft([...linksIn(body), ...linksIn(flight)].filter(gone), `${name}: links on ${path}`)
            .toEqual([]);
        }

        const marks = off.flatMap((id) => {
          const owns = OWNS[id];
          return owns === "unbuilt" ? [] : owns.marks;
        });

        if (off.includes("search")) {
          expect.soft((await search("agent")).status, `${name}: search API`).toBe(404);
        } else {
          for (const word of [...Object.values(MARK), PRIVATE].filter((w) => w !== MARK.chat)) {
            const found = await search(word);
            expect.soft(found.status, `${name}: search for ${word}`).toBe(200);
            const { results } = JSON.parse(found.text) as { results: { url: string }[] };
            expect
              .soft(
                results.map((hit) => hit.url).filter((url) => gone(pathOf(url) ?? "/")),
                `${name}: results for ${word}`,
              )
              .toEqual([]);
            if (off.length === 0 && INDEXED.includes(word)) {
              expect.soft(results.length, `control: search finds ${word}`).toBeGreaterThan(0);
            }
            corpus.push(JSON.stringify(results));
          }
        }

        if (off.includes("chat")) {
          expect.soft((await chat(`${MARK.chat} walnut`)).status, `${name}: chat API`).toBe(404);
        } else {
          for (const word of [...Object.values(MARK), PRIVATE, "nothingmatchesthis"]) {
            const answer = await chat(`${word} walnut`);
            expect.soft(answer.status, `${name}: chat about ${word}`).toBe(200);
            const { links = [], citations = [] } = JSON.parse(answer.text) as {
              links?: { url: string }[];
              citations?: { url: string }[];
            };
            expect
              .soft(
                [...links, ...citations].map((link) => link.url).filter((url) => gone(url)),
                `${name}: links in the chat answer about ${word}`,
              )
              .toEqual([]);
            corpus.push(answer.text);
          }
          const abstained = await chat("sample-unsupported walnut");
          const reply = JSON.parse(abstained.text) as { kind: string; links: { url: string }[] };
          expect.soft(reply.kind, `${name}: an abstention`).toBe("abstain");
          expect
            .soft(
              reply.links.map((link) => link.url),
              `${name}: where an abstention points`,
            )
            .toEqual(off.includes("contact") ? [] : ["/contact"]);
        }

        const all = corpus.join("\n");
        expect
          .soft(
            [...marks, PRIVATE].filter((mark) => all.includes(mark)),
            `${name}: content served`,
          )
          .toEqual([]);
        expect.soft(await inBuild([...marks, PRIVATE]), `${name}: build output`).toEqual([]);

        const live = await widgets(browser);
        expect.soft(live.searchButtons > 0, `${name}: search button`).toBe(!off.includes("search"));
        expect.soft(live.launchers > 0, `${name}: chat launcher`).toBe(!off.includes("chat"));
        expect
          .soft(
            live.links.filter((href) => gone(pathOf(href) ?? "/")),
            `${name}: links in the chat panel`,
          )
          .toEqual([]);
        if (off.includes("writing")) {
          expect.soft(live.text, `${name}: chat starters`).not.toMatch(/essay/i);
          expect
            .soft(await readdir(join(APP, "public", "media")), `${name}: essay images`)
            .toEqual([]);
        }
        if (off.includes("resume")) {
          expect.soft(await readdir(join(APP, "public")), name).not.toContain("resume.pdf");
        }

        if (off.length === 0) {
          const built = (await inBuild(Object.values(MARK))).join("\n");
          for (const mark of Object.values(MARK).filter((word) => word !== MARK.chat)) {
            expect.soft(all, `control: ${mark} is served when everything is on`).toContain(mark);
            expect.soft(built, `control: ${mark} is in the build`).toContain(mark);
          }
          expect.soft(all, "control: chat quotes its fact").toContain(MARK.chat);
          expect
            .soft(live.notice, "control: the unavailable notice points on")
            .toEqual(["/search", "/contact"]);
          expect.soft(pages.get(WRITING_ARTICLE)?.status, "control: an essay").toBe(200);
          for (const id of FEATURE_IDS.filter((one) => OWNS[one] !== "unbuilt")) {
            for (const route of FEATURES[id].routes.filter((one) => !one.startsWith("/api/"))) {
              expect.soft(pages.get(route)?.status, `control: ${route} is served`).toBe(200);
            }
          }
          for (const [path, { status, body }] of pages) {
            if (status === 200) shown.set(path, visible(body));
          }
        }
        for (const id of UNBUILT) {
          for (const route of FEATURES[id].routes) {
            expect.soft((await get(route)).status, `${name}: ${route}`).toBe(404);
          }
        }
        if (name === "unbuilt off") {
          for (const [path, before] of shown) {
            expect.soft(visible(pages.get(path)?.body ?? ""), `${name}: ${path}`).toBe(before);
          }
        }
      } finally {
        await stop(server);
      }
      console.log(`${name}: build ${built} ms, checks ${Date.now() - began - built} ms`);
    });
  }

  await test.step("a release with no search passages answers calmly", async () => {
    const reader = seed("switch", "[]");
    seed("unindex");
    build(reader);
    const server = await serve(reader);
    try {
      const reply = await search("agent");
      expect(reply.status).toBe(200);
      expect(JSON.parse(reply.text)).toEqual({ mode: "keyword", results: [], next: null });
      const page = await browser.newPage({ baseURL: BASE });
      await page.goto("/search?q=agent");
      await expect(page.getByRole("status")).toContainText(
        "Nothing matched \u201cagent\u201d. Try other words, or browse from the menu.",
      );
      await page.close();
    } finally {
      await stop(server);
    }
  });
});
