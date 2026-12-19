import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_FILE, newKey, readBuffer } from "../../../lib/essays.ts";
import { POST } from "./route.ts";

let root: string;
const saved = { ...process.env };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "myblog-route-"));
  process.env.MYBLOG_ROOT = root;
  process.env.ADMIN_TARGET_FILE = join(root, "no-target-file");
  process.env.DATABASE_URL_OWNER_ADMIN = "postgres://owner:pw@127.0.0.1:5432/db";
});

afterEach(() => {
  process.env = { ...saved };
  rmSync(root, { recursive: true, force: true });
});

function form(over: Record<string, string>): Request {
  const data = new FormData();
  const all: Record<string, string> = {
    displayedTarget: "local",
    key: "a-draft",
    base: NO_FILE,
    place: "drafts",
    intent: "preview",
    title: "A draft",
    slug: "a-draft",
    summary: "Short.",
    tags: "",
    status: "draft",
    date: "",
    extra: "",
    body: "Hello.\n",
    ...over,
  };
  for (const [name, value] of Object.entries(all)) data.set(name, value);
  return new Request("http://127.0.0.1:4100/writing/edit", { method: "POST", body: data });
}

describe("every accepted form is kept", () => {
  test("a 70,000 char control character body previews", async () => {
    const body = "\u0001".repeat(70_000);
    const response = await POST(form({ body }));
    expect(response.status).toBe(303);
    expect(readBuffer(root, "a-draft")?.fields.body).toBe(body);
  });

  test("a 200,000 char body of quotes previews", async () => {
    const body = '"'.repeat(199_975);
    const response = await POST(form({ body }));
    expect(response.status).toBe(303);
    expect(readBuffer(root, "a-draft")?.fields.body).toBe(body);
  });

  test("a conflicting save of a control character body answers 409 and keeps the edits", async () => {
    const first = await POST(form({ intent: "save" }));
    expect(first.status).toBe(303);
    const body = "\u0001".repeat(70_000);
    const response = await POST(form({ intent: "save", body }));
    expect(response.status).toBe(409);
    const kept = readBuffer(root, "a-draft");
    expect(kept?.fields.body).toBe(body);
    expect(kept?.notice?.kind).toBe("error");
  });

  test("a conflicting save of a body of quotes answers 409 and keeps the edits", async () => {
    await POST(form({ intent: "save" }));
    const body = '"'.repeat(150_000);
    const response = await POST(form({ intent: "save", body }));
    expect(response.status).toBe(409);
    expect(readBuffer(root, "a-draft")?.fields.body).toBe(body);
  });

  test("a save of a body at the form cap is refused and still keeps the edits", async () => {
    const body = '"'.repeat(199_975);
    const response = await POST(form({ intent: "save", body }));
    expect(response.status).toBe(303);
    expect(readBuffer(root, "a-draft")?.fields.body).toBe(body);
  });
});

describe("two new essays never share a buffer", () => {
  test("saving one leaves the other tab's buffer", async () => {
    const a = newKey();
    const b = newKey();
    await POST(form({ key: a, slug: "first", intent: "preview", body: "A text" }));
    await POST(form({ key: b, slug: "second", intent: "preview", body: "B text" }));
    const saved = await POST(form({ key: a, slug: "first", intent: "save", body: "A text" }));
    expect(saved.status).toBe(303);
    expect(readFileSync(join(root, "drafts", "first.md"), "utf8")).toContain("A text");
    expect(readBuffer(root, a)).toBeUndefined();
    expect(readBuffer(root, b)?.fields.body).toBe("B text");
  });

  test("a new key may carry any slug but the bare key new may not", async () => {
    const ok = await POST(form({ key: newKey(), slug: "other", intent: "preview" }));
    expect(ok.status).toBe(303);
    const bad = await POST(form({ key: "new", slug: "other", intent: "preview" }));
    expect(bad.status).toBe(400);
  });
});
