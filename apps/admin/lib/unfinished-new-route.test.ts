import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { POST } from "../app/unfinished/save/route.ts";

const HOST = "admin.localhost:4100";
let root = "";
let targetFile = "";
const saved = { root: process.env.ADMIN_CONTENT_ROOT, file: process.env.ADMIN_TARGET_FILE };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "unfinished-route-"));
  mkdirSync(join(root, "content", "unfinished"), { recursive: true });
  targetFile = join(root, "target");
  writeFileSync(targetFile, "local\n");
  process.env.ADMIN_CONTENT_ROOT = root;
  process.env.ADMIN_TARGET_FILE = targetFile;
});

afterEach(() => {
  process.env.ADMIN_CONTENT_ROOT = saved.root;
  process.env.ADMIN_TARGET_FILE = saved.file;
  rmSync(root, { recursive: true, force: true });
});

function create(fields: Record<string, string>, headers: Record<string, string> = {}): Request {
  const form = new FormData();
  form.set("action", "create");
  form.set("displayedTarget", "local");
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return new Request(`http://${HOST}/unfinished/save`, {
    method: "POST",
    body: form,
    headers: {
      host: HOST,
      origin: `http://${HOST}`,
      referer: `http://${HOST}/unfinished`,
      ...headers,
    },
  });
}

const FIELDS = {
  title: "Sample Route Idea",
  question: "Sample: why?",
  status: "exploring",
  text: "Sample body.",
};
const listing = () => readdirSync(join(root, "content", "unfinished"));

describe("POST /unfinished/save action=create", () => {
  test("creates the file, and a second identical POST is refused with 409", async () => {
    const first = await POST(create(FIELDS));
    expect(first.status).toBe(303);
    expect(listing()).toEqual(["sample-route-idea.md"]);
    const second = await POST(create(FIELDS));
    expect(second.status).toBe(409);
    expect(await second.text()).toContain("already exists");
    expect(listing()).toEqual(["sample-route-idea.md"]);
  });

  test("refuses a foreign origin and writes nothing", async () => {
    const res = await POST(create(FIELDS, { origin: "http://evil.example" }));
    expect(res.status).toBe(403);
    expect(listing()).toEqual([]);
  });

  test("refuses a stale displayed target", async () => {
    const res = await POST(create({ ...FIELDS, displayedTarget: "prod" }));
    expect(res.status).toBe(409);
    expect(listing()).toEqual([]);
  });

  test("refuses invalid input with 422", async () => {
    const res = await POST(create({ ...FIELDS, title: "!!!" }));
    expect(res.status).toBe(422);
    expect(listing()).toEqual([]);
  });
});
