import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { type Connection, closeAll, connect, type Env } from "@myblog/db/client";
import { isEligible } from "@myblog/persona/eligibility";
import { migrate, realRun } from "../../../scripts/db.ts";
import {
  approveFact,
  type FactInput,
  instant,
  loadPersona,
  parseFact,
  parseVoice,
  previewRows,
  publishVersion,
  revokeFact,
  saveFact,
  saveVoice,
  setAiEnabled,
  type VoiceInput,
} from "./persona.ts";

const GOOD_FACT: FactInput = {
  id: "",
  label: "Sample garden",
  body: "Sample note: the garden has twelve sample tomatoes.",
  source: "Sample source",
  effectiveFrom: "2026-01-01",
  effectiveTo: "",
  expiresOn: "",
  version: "",
};
const GOOD_VOICE: VoiceInput = {
  id: "",
  voice: "Sample voice, plain and short.",
  styleExamples: "Sample example one\n\n  Sample example two ",
  boundaries: "Sample boundary",
  version: "",
};
const VERSION = "2026-12-19 10:11:12.123456+00";

describe("parseVoice", () => {
  test("accepts a good form, drops blank example lines and flattens text", () => {
    const result = parseVoice(GOOD_VOICE);
    expect(result.ok && result.value.styleExamples).toEqual([
      "Sample example one",
      "Sample example two",
    ]);
  });
  test("refuses an empty voice, too many examples and an edit with no version", () => {
    expect(parseVoice({ ...GOOD_VOICE, voice: "  " }).ok).toBe(false);
    const nine = Array.from({ length: 9 }, (_, i) => `Sample ${i}`).join("\n");
    expect(parseVoice({ ...GOOD_VOICE, styleExamples: nine }).ok).toBe(false);
    expect(parseVoice({ ...GOOD_VOICE, id: "3", version: "" })).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(parseVoice({ ...GOOD_VOICE, id: "3", version: VERSION }).ok).toBe(true);
    expect(parseVoice({ ...GOOD_VOICE, id: "abc", version: VERSION }).ok).toBe(false);
  });
});

describe("instant", () => {
  test("reads a Date, text and null, and refuses text that is no time", () => {
    expect(instant(null)).toBeNull();
    expect(instant("2026-01-02 03:04:05+00")?.toISOString()).toBe("2026-01-02T03:04:05.000Z");
    expect(instant(new Date(0))?.getTime()).toBe(0);
    expect(() => instant("garbage")).toThrow("unreadable timestamp");
  });
});

describe("parseFact", () => {
  test("accepts a good form", () => {
    const result = parseFact(GOOD_FACT);
    expect(result.ok && result.value).toMatchObject({ label: "Sample garden", effectiveTo: null });
  });
  test("refuses a missing label or body, bad dates and an inverted window", () => {
    expect(parseFact({ ...GOOD_FACT, label: " " }).ok).toBe(false);
    expect(parseFact({ ...GOOD_FACT, body: "" }).ok).toBe(false);
    expect(parseFact({ ...GOOD_FACT, expiresOn: "2026-02-30" }).ok).toBe(false);
    expect(parseFact({ ...GOOD_FACT, effectiveTo: "2026-01-01" }).ok).toBe(false);
    expect(parseFact({ ...GOOD_FACT, id: "2", version: "" })).toMatchObject({ status: 400 });
  });
});

const adminUrl = process.env.DATABASE_URL_LOCAL ?? "";
const passwords = {
  web_reader: process.env.WEB_READER_PASSWORD ?? "",
  indexer: process.env.INDEXER_PASSWORD ?? "",
  owner_admin: process.env.OWNER_ADMIN_PASSWORD ?? "",
};
const required = process.env.REQUIRE_DB === "1";

function privileged(url: string): Connection {
  return connect("owner_admin", { DATABASE_URL_OWNER_ADMIN: url });
}

async function reachable(): Promise<string> {
  if (adminUrl === "") return "DATABASE_URL_LOCAL is not set";
  if (Object.values(passwords).some((p) => p === "")) return "role passwords are not set";
  const probe = privileged(adminUrl);
  try {
    await probe.sql`select 1`;
    return "";
  } catch (error) {
    return `database is not reachable: ${(error as Error).message}`;
  } finally {
    await probe.close();
  }
}

const skipReason = await reachable();
if (skipReason !== "") {
  const message = `persona.test.ts database tests skipped: ${skipReason}`;
  if (required) throw new Error(message);
  console.warn(message);
}

const scratch = `pe_${randomBytes(6).toString("hex")}`;
const root = join(import.meta.dir, "../../..");

function urlFor(user: string, password: string, database: string): string {
  const url = new URL(adminUrl);
  url.username = user;
  url.password = password;
  url.pathname = `/${database}`;
  return url.toString();
}

let maintenance: Connection["sql"];
let superSql: Connection["sql"];
let admin: Connection;
let web: Connection;

const NOW = () => new Date();
const factInDb = async (id: number) =>
  (
    await superSql`select audience, approved_at, revoked_at, generation from persona_facts where id = ${id}`
  )[0];

async function newFact(over: Partial<FactInput> = {}): Promise<number> {
  const ok = await saveFact(admin, { ...GOOD_FACT, ...over });
  expect(ok).toEqual({ ok: true });
  const rows = await superSql<{ id: string }[]>`select max(id)::text as id from persona_facts`;
  return Number(rows[0]?.id);
}

async function versionOf(id: number): Promise<string> {
  const rows = await superSql<
    { v: string }[]
  >`select updated_at::text as v from persona_facts where id = ${id}`;
  return rows[0]?.v as string;
}

async function seedPassage(id: number) {
  await superSql`insert into search_passages (source_type, source_id, url, title, text, audience)
    values ('fact', ${String(id)}, '/about', 'Sample garden', 'Sample passage', 'chat')`;
}

describe.skipIf(skipReason !== "")("the persona against the real database", () => {
  beforeAll(async () => {
    const superUser = decodeURIComponent(new URL(adminUrl).username);
    const superPass = decodeURIComponent(new URL(adminUrl).password);
    maintenance = privileged(adminUrl).sql;
    await maintenance.unsafe(`create database ${scratch}`);
    const scratchAdmin = urlFor(superUser, superPass, scratch);
    superSql = privileged(scratchAdmin).sql;
    migrate(
      {
        run: realRun,
        env: {
          DATABASE_URL_LOCAL: scratchAdmin,
          WEB_READER_PASSWORD: passwords.web_reader,
          INDEXER_PASSWORD: passwords.indexer,
          OWNER_ADMIN_PASSWORD: passwords.owner_admin,
        },
        dotenv: () => ({}),
        now: () => new Date(),
        root,
        log: () => {},
      },
      "local",
      "packages/db/migrations",
    );
    const env: Env = {
      DATABASE_URL_WEB_READER: urlFor("web_reader", passwords.web_reader, scratch),
      DATABASE_URL_OWNER_ADMIN: urlFor("owner_admin", passwords.owner_admin, scratch),
    };
    admin = connect("owner_admin", env);
    web = connect("web_reader", env);
  }, 180_000);

  afterAll(async () => {
    await closeAll();
    const cleanup = privileged(adminUrl);
    await cleanup.sql.unsafe(`drop database if exists ${scratch} with (force)`);
    await cleanup.close();
  });

  beforeEach(async () => {
    await superSql`truncate persona_facts, persona_versions, audit_events, search_passages restart identity cascade`;
    await superSql`update settings set value = 'false' where key = 'ai_enabled'`;
  });

  test("a new fact is private and unapproved and the public view cannot see it", async () => {
    const id = await newFact();
    expect(await factInDb(id)).toMatchObject({ audience: "private", approved_at: null });
    expect((await web.sql`select count(*)::int as n from public_persona_facts`)[0]?.n).toBe(0);
  });

  test("approval needs the explicit box and then the public view shows the fact", async () => {
    const id = await newFact();
    const version = await versionOf(id);
    expect(await approveFact(admin, { id: String(id), allow: null, version })).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(await approveFact(admin, { id: String(id), allow: "yes", version })).toMatchObject({
      ok: false,
    });
    expect(await approveFact(admin, { id: String(id), allow: "on", version })).toEqual({
      ok: true,
    });
    expect((await web.sql`select label from public_persona_facts`).map((r) => r.label)).toEqual([
      "Sample garden",
    ]);
  });

  test("approval with a stale version or an expired fact is refused", async () => {
    const id = await newFact({ expiresOn: "2026-01-02" });
    const version = await versionOf(id);
    expect(await approveFact(admin, { id: String(id), allow: "on", version })).toMatchObject({
      ok: false,
      status: 409,
    });
    const other = await newFact();
    expect(
      await approveFact(admin, { id: String(other), allow: "on", version: VERSION }),
    ).toMatchObject({ ok: false, status: 409 });
  });

  test("editing an approved fact withdraws the approval, bumps the generation and drops passages", async () => {
    const id = await newFact();
    await approveFact(admin, { id: String(id), allow: "on", version: await versionOf(id) });
    await seedPassage(id);
    const before = await factInDb(id);
    const edited = await saveFact(admin, {
      ...GOOD_FACT,
      id: String(id),
      body: "Sample note: changed claim.",
      version: await versionOf(id),
    });
    expect(edited).toEqual({ ok: true });
    const after = await factInDb(id);
    expect(after).toMatchObject({ audience: "private", approved_at: null });
    expect(after?.generation).toBe((before?.generation as number) + 1);
    expect((await superSql`select 1 from search_passages`).count).toBe(0);
  });

  test("an edit from a stale form gets a 409 and changes nothing", async () => {
    const id = await newFact();
    const result = await saveFact(admin, { ...GOOD_FACT, id: String(id), version: VERSION });
    expect(result).toMatchObject({ ok: false, status: 409 });
  });

  test("revoke removes the fact's passages in the same transaction and bumps the generation", async () => {
    const id = await newFact();
    const other = await newFact({ label: "Sample other" });
    await approveFact(admin, { id: String(id), allow: "on", version: await versionOf(id) });
    await seedPassage(id);
    await seedPassage(other);
    const before = await factInDb(id);
    expect(await revokeFact(admin, String(id))).toEqual({ ok: true });
    const after = await factInDb(id);
    expect(after?.revoked_at).not.toBeNull();
    expect(after?.audience).toBe("private");
    expect(after?.generation).toBe((before?.generation as number) + 1);
    const left = await superSql<{ source_id: string }[]>`select source_id from search_passages`;
    expect(left.map((r) => r.source_id)).toEqual([String(other)]);
    expect((await web.sql`select count(*)::int as n from public_persona_facts`)[0]?.n).toBe(0);
  });

  test("a revoked fact cannot be edited or approved again", async () => {
    const id = await newFact();
    const version = await versionOf(id);
    await revokeFact(admin, String(id));
    expect(
      await saveFact(admin, { ...GOOD_FACT, id: String(id), version: await versionOf(id) }),
    ).toMatchObject({
      ok: false,
    });
    expect(await approveFact(admin, { id: String(id), allow: "on", version })).toMatchObject({
      ok: false,
    });
    expect(await revokeFact(admin, "999999")).toMatchObject({ ok: false });
  });

  test("the preview rows carry what the law needs and a revoked fact is not eligible", async () => {
    const id = await newFact();
    await approveFact(admin, { id: String(id), allow: "on", version: await versionOf(id) });
    await revokeFact(admin, String(id));
    const rows = await previewRows(admin);
    const row = rows[0] as (typeof rows)[number];
    expect(row.revokedAt).not.toBeNull();
    expect(isEligible(row, NOW(), row.generation)).toBe(false);
  });

  test("an approved fact is eligible through the preview rows and an expired one is not", async () => {
    const id = await newFact();
    await approveFact(admin, { id: String(id), allow: "on", version: await versionOf(id) });
    const row = (await previewRows(admin))[0] as Awaited<ReturnType<typeof previewRows>>[number];
    expect(row.approvedAt).toBeInstanceOf(Date);
    expect(isEligible(row, NOW(), row.generation)).toBe(true);
    expect(isEligible(row, new Date("2025-01-01T00:00:00Z"), row.generation)).toBe(false);
    expect(isEligible({ ...row, expiresAt: new Date(0) }, NOW(), row.generation)).toBe(false);
  });

  test("the voice is a draft until published, and one version is published at a time", async () => {
    expect(await saveVoice(admin, GOOD_VOICE)).toEqual({ ok: true });
    let view = await loadPersona(admin, NOW());
    expect(view.published).toBeNull();
    const draft = view.draft;
    expect(draft?.styleExamples).toHaveLength(2);
    expect(
      await saveVoice(admin, {
        ...GOOD_VOICE,
        id: String(draft?.id),
        voice: "Sample voice two",
        version: draft?.version,
      }),
    ).toEqual({ ok: true });
    expect(await publishVersion(admin, String(draft?.id))).toEqual({ ok: true });
    view = await loadPersona(admin, NOW());
    expect(view.published?.voice).toBe("Sample voice two");
    expect(view.draft).toBeNull();
    expect(await saveVoice(admin, { ...GOOD_VOICE, voice: "Sample voice three" })).toEqual({
      ok: true,
    });
    const next = (await loadPersona(admin, NOW())).draft;
    expect(await publishVersion(admin, String(next?.id))).toEqual({ ok: true });
    const count = await superSql`select 1 from persona_versions where published`;
    expect(count.count).toBe(1);
    expect(await publishVersion(admin, "999999")).toMatchObject({ ok: false });
  });

  test("after a second publish the retired version is neither the draft nor editable", async () => {
    await saveVoice(admin, { ...GOOD_VOICE, voice: "Sample first" });
    const first = (await loadPersona(admin, NOW())).draft;
    await publishVersion(admin, String(first?.id));
    await saveVoice(admin, { ...GOOD_VOICE, voice: "Sample second" });
    const second = (await loadPersona(admin, NOW())).draft;
    await publishVersion(admin, String(second?.id));
    const view = await loadPersona(admin, NOW());
    expect(view.draft).toBeNull();
    expect(view.published?.styleExamples).toHaveLength(2);
    expect(view.published?.boundaries).toBe("Sample boundary");
    const retired = await saveVoice(admin, {
      ...GOOD_VOICE,
      id: String(first?.id),
      voice: "Sample overwrite",
      version: first?.version,
    });
    expect(retired).toMatchObject({ ok: false });
    expect(await publishVersion(admin, String(first?.id))).toMatchObject({ ok: false });
    expect((await loadPersona(admin, NOW())).published?.voice).toBe("Sample second");
  });

  test("a stale voice form is refused with 409", async () => {
    await saveVoice(admin, GOOD_VOICE);
    const draft = (await loadPersona(admin, NOW())).draft;
    const result = await saveVoice(admin, {
      ...GOOD_VOICE,
      id: String(draft?.id),
      version: VERSION,
    });
    expect(result).toMatchObject({ ok: false, status: 409 });
  });

  test("AI on and off is stored in the public setting and only the box value turns it on", async () => {
    expect(await setAiEnabled(admin, "on")).toEqual({ ok: true });
    expect((await loadPersona(admin, NOW())).aiEnabled).toBe(true);
    expect(
      (await web.sql`select value from public_settings where key = 'ai_enabled'`)[0]?.value,
    ).toBe(true);
    expect(await setAiEnabled(admin, null)).toEqual({ ok: true });
    expect((await loadPersona(admin, NOW())).aiEnabled).toBe(false);
    expect(await setAiEnabled(admin, "true")).toMatchObject({ ok: false, status: 400 });
  });

  test("every write leaves an audit event and the connection must be owner_admin", async () => {
    const id = await newFact();
    await revokeFact(admin, String(id));
    const actions = (
      await superSql<{ action: string }[]>`select action from audit_events order by id`
    ).map((r) => r.action);
    expect(actions).toEqual(["persona.fact.save", "persona.fact.revoke"]);
    await expect(saveFact(web, GOOD_FACT)).rejects.toThrow("owner_admin");
  });
});
