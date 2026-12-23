import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeAll, connect } from "@myblog/db/client";
import postgres from "postgres";
import { samplePdf } from "../../../fixtures/resume-pdf.ts";
import { migrate, realRun } from "../../../scripts/db.ts";
import { readAbout } from "./about.ts";
import { createDeployer, type NotifyResult } from "./deploy.ts";
import type { Resolved } from "./target.ts";

const required = process.env.REQUIRE_DB === "1";
const adminUrl = process.env.DATABASE_URL_LOCAL ?? "";
const passwords = {
  web_reader: process.env.WEB_READER_PASSWORD ?? "",
  indexer: process.env.INDEXER_PASSWORD ?? "",
  owner_admin: process.env.OWNER_ADMIN_PASSWORD ?? "",
};
const scratch = `deploy_saves_${randomBytes(6).toString("hex")}`;
const root = join(import.meta.dir, "../../..");
const HOST = "admin.localhost:4100";
const PROD_URL = "postgres://owner_admin:x@prod.example.test:5432/postgres";

function urlFor(user: string, password: string): string {
  const url = new URL(adminUrl);
  url.username = user;
  url.password = password;
  url.pathname = `/${scratch}`;
  return url.toString();
}

async function probe(): Promise<string> {
  if (adminUrl === "") return "DATABASE_URL_LOCAL is not set";
  if (Object.values(passwords).includes("")) return "a role password is not set";
  const server = postgres(adminUrl, { max: 1, connect_timeout: 3, onnotice: () => {} });
  try {
    await server`select 1`;
    return "";
  } catch (error) {
    return `database is not reachable: ${(error as Error).message}`;
  } finally {
    await server.end({ timeout: 1 });
  }
}

/** The saves under test write to a database made for this run, never to the one that is there. */
async function onServer(statement: string): Promise<void> {
  const server = postgres(adminUrl, { max: 1, onnotice: () => {} });
  try {
    await server.unsafe(statement);
  } finally {
    await server.end({ timeout: 1 });
  }
}

const skipReason = await probe();
if (skipReason !== "" && required) throw new Error(`deploy-saves.db.test.ts: ${skipReason}`);
if (skipReason !== "") console.warn(`deploy-saves.db.test.ts skipped: ${skipReason}`);

const shelfRoute = await import("../app/shelf/save/route.ts");
const aboutRoute = await import("../app/about/save/route.ts");
const resumeRoute = await import("../app/resume/save/route.ts");
const unfinishedRoute = await import("../app/unfinished/save/route.ts");
const personaRoute = await import("../app/persona/save/route.ts");

type Slot = { __adminDeployer?: { notify: (resolved: Resolved) => NotifyResult } };
const saved = { ...process.env };
const savedSlot = (globalThis as Slot).__adminDeployer;
let dir = "";
let notified: string[] = [];
let posts: number[] = [];

function install(): void {
  const inner = createDeployer({
    env: { VERCEL_DEPLOY_HOOK_URL: "http://127.0.0.1:9/hook", ADMIN_DEPLOY_ALLOW_LOOPBACK: "1" },
    fetch: (async () => {
      posts.push(Date.now());
      return new Response("{}", { status: 201 });
    }) as unknown as typeof fetch,
    debounceMs: 40,
    record: async () => {},
  });
  (globalThis as Slot).__adminDeployer = {
    notify(resolved) {
      notified.push(resolved.target);
      return inner.notify(resolved);
    },
  };
}

function leftoverProdFile(): void {
  writeFileSync(join(dir, ".admin-target"), "prod\n");
}

const settle = () => new Promise((done) => setTimeout(done, 120));

function formRequest(path: string, fields: Record<string, string | string[]>): Request {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    for (const item of Array.isArray(value) ? value : [value]) data.append(name, item);
  }
  return new Request(`http://${HOST}${path}`, {
    method: "POST",
    headers: { host: HOST, origin: `http://${HOST}` },
    body: data,
  });
}

async function withLength(request: Request): Promise<Request> {
  const body = await request.arrayBuffer();
  const headers = new Headers(request.headers);
  headers.set("content-type", request.headers.get("content-type") ?? "");
  headers.set("content-length", String(body.byteLength));
  return new Request(request.url, { method: "POST", headers, body });
}

function shelfSave(title: string): Request {
  const value = {
    op: "save",
    id: null,
    kind: "book",
    title,
    creator: "Sample Author",
    url: "https://example.com/a",
    note: "A note",
    startedOn: "2026-01-02",
    finishedOn: "",
    position: "3",
    hidden: true,
  };
  return new Request(`http://${HOST}/shelf/save`, {
    method: "POST",
    headers: { host: HOST, origin: `http://${HOST}`, "content-type": "application/json" },
    body: JSON.stringify({ save: crypto.randomUUID(), version: null, value }),
  });
}

async function uploadedId(): Promise<number> {
  const data = new FormData();
  data.set("displayedTarget", "local");
  data.set("intent", "upload");
  data.set(
    "file",
    new File([Buffer.from(await samplePdf(1, `deploy ${Math.random()}`))], "sample.pdf", {
      type: "application/pdf",
    }),
  );
  const request = await withLength(
    new Request(`http://${HOST}/resume/save`, {
      method: "POST",
      headers: { host: HOST },
      body: data,
    }),
  );
  const response = await resumeRoute.POST(request);
  expect(await response.json()).toMatchObject({ ok: true });
  const rows = await connect("owner_admin").sql`select max(id)::int as id from resume_pdfs`;
  return Number(rows[0]?.id);
}

async function resumeIntent(target: string, intent: string, id: number): Promise<Response> {
  const request = await withLength(
    formRequest("/resume/save", { displayedTarget: target, intent, id: String(id) }),
  );
  return resumeRoute.POST(request);
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "admin-deploy-saves-"));
  mkdirSync(join(dir, "content", "unfinished"), { recursive: true });
  process.env.ADMIN_CONTENT_ROOT = dir;
  process.env.ADMIN_TARGET_FILE = join(dir, ".admin-target");
  process.env.PROD_OWNER_ADMIN_URL = PROD_URL;
  if (skipReason !== "") return;
  await onServer(`create database ${scratch}`);
  const base = new URL(adminUrl);
  const env = {
    DATABASE_URL_LOCAL: urlFor(
      decodeURIComponent(base.username),
      decodeURIComponent(base.password),
    ),
    WEB_READER_PASSWORD: passwords.web_reader,
    INDEXER_PASSWORD: passwords.indexer,
    OWNER_ADMIN_PASSWORD: passwords.owner_admin,
  };
  migrate(
    { run: realRun, env, dotenv: () => ({}), now: () => new Date(), root, log: () => {} },
    "local",
    "packages/db/migrations",
  );
  await closeAll();
  process.env.DATABASE_URL_OWNER_ADMIN = urlFor("owner_admin", passwords.owner_admin);
}, 120_000);

beforeEach(() => {
  notified = [];
  posts = [];
  install();
});

afterEach(() => {
  (globalThis as Slot).__adminDeployer = savedSlot;
});

afterAll(async () => {
  process.env = { ...saved };
  rmSync(dir, { recursive: true, force: true });
  await closeAll();
  if (skipReason === "") await onServer(`drop database if exists ${scratch} with (force)`);
});

describe.skipIf(skipReason !== "")("no save calls the deploy hook or leaves the local copy", () => {
  test("a leftover prod target file changes nothing: the row lands locally", async () => {
    leftoverProdFile();
    const title = `Deploy leftover ${Math.random()}`;
    const response = await shelfRoute.POST(shelfSave(title));
    expect(await response.json()).toMatchObject({ status: "saved" });
    const rows = await connect("owner_admin")
      .sql`select count(*)::int as n from media_entries where title = ${title}`;
    expect(rows[0]?.n).toBe(1);
    await settle();
    expect(posts.length).toBe(0);
  });

  test("a local shelf save never reaches the hook", async () => {
    const response = await shelfRoute.POST(shelfSave("Deploy shelf local"));
    expect(await response.json()).toMatchObject({ status: "saved" });
    await settle();
    expect(posts.length).toBe(0);
  });

  test("a local profile save never reaches the hook", async () => {
    const { who } = await readAbout();
    const response = await aboutRoute.POST(
      new Request(`http://${HOST}/about/save`, {
        method: "POST",
        headers: { host: HOST, origin: `http://${HOST}`, "content-type": "application/json" },
        body: JSON.stringify({
          save: crypto.randomUUID(),
          version: who.version,
          value: {
            part: "who",
            name: who.name || "Sample Person",
            shortBio: who.shortBio,
          },
        }),
      }),
    );
    expect(await response.json()).toMatchObject({ status: "saved" });
    await settle();
    expect(posts.length).toBe(0);
    if (!who.name) await connect("owner_admin").sql`delete from profile`;
  });

  test("a local résumé activation never reaches the hook", async () => {
    const id = await uploadedId();
    const response = await resumeIntent("local", "activate", id);
    expect(await response.json()).toMatchObject({ ok: true });
    await settle();
    expect(posts.length).toBe(0);
  });

  test("unfinished entries are files and never reach the deployer", async () => {
    const response = await unfinishedRoute.POST(
      formRequest("/unfinished/save", {
        displayedTarget: "local",
        action: "create",
        title: "Deploy sample entry",
        question: "Does it deploy?",
        status: "exploring",
        text: "Sample body.",
      }),
    );
    expect(response.status).toBe(303);
    expect(notified).toEqual([]);
  });

  test("persona changes are read at request time and never reach the deployer", async () => {
    const response = await personaRoute.POST(
      formRequest("/persona/save", { displayedTarget: "local", intent: "ai", enabled: "on" }),
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("saved-live-local");
    expect(notified).toEqual([]);
  });
});
