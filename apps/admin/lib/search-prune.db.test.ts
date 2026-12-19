import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { type Connection, closeAll, connect } from "@myblog/db/client";
import postgres from "postgres";
import { migrate, realRun } from "../../../scripts/db.ts";
import { afterProjectSave, pruneProjectPassages } from "./search-prune.ts";

const adminUrl = process.env.DATABASE_URL_LOCAL ?? "";
const passwords = {
  web_reader: process.env.WEB_READER_PASSWORD ?? "",
  indexer: process.env.INDEXER_PASSWORD ?? "",
  owner_admin: process.env.OWNER_ADMIN_PASSWORD ?? "",
};
const required = process.env.REQUIRE_DB === "1";

async function reachable(): Promise<string> {
  if (adminUrl === "") return "DATABASE_URL_LOCAL is not set";
  if (Object.values(passwords).some((v) => v === "")) return "a role password is not set";
  const probe = postgres(adminUrl, { max: 1, connect_timeout: 3, onnotice: () => {} });
  try {
    await probe`select 1`;
    return "";
  } catch (error) {
    return `database is not reachable: ${(error as Error).message}`;
  } finally {
    await probe.end({ timeout: 1 });
  }
}

const skipReason = await reachable();
if (skipReason !== "" && required) throw new Error(`search-prune.db.test.ts: ${skipReason}`);

const scratch = `prune_${randomBytes(6).toString("hex")}`;
const root = join(import.meta.dir, "../../..");

function urlFor(user: string, password: string, database: string): string {
  const url = new URL(adminUrl);
  url.username = user;
  url.password = password;
  url.pathname = `/${database}`;
  return url.toString();
}

describe.skipIf(skipReason !== "")("project passages after an admin save", () => {
  let maintenance: postgres.Sql;
  let admin: Connection;
  let web: Connection;

  const visible = async () => {
    const rows =
      await web.sql`select source_type, source_id from search_passages_query('quartz', null, 20)`;
    return [...new Set(rows.map((r) => `${r.source_type}:${r.source_id}`))].sort();
  };

  beforeAll(async () => {
    maintenance = postgres(adminUrl, { max: 1, onnotice: () => {} });
    await maintenance.unsafe(`create database ${scratch}`);
    const base = new URL(adminUrl);
    migrate(
      {
        run: realRun,
        env: {
          DATABASE_URL_LOCAL: urlFor(
            decodeURIComponent(base.username),
            decodeURIComponent(base.password),
            scratch,
          ),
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
    web = connect("web_reader", {
      DATABASE_URL_WEB_READER: urlFor("web_reader", passwords.web_reader, scratch),
    });
    admin = connect("owner_admin", {
      DATABASE_URL_OWNER_ADMIN: urlFor("owner_admin", passwords.owner_admin, scratch),
    });
    await admin.sql`insert into projects (slug, title_override, summary_override, hidden)
      values ('stays', 'Stays', 'quartz stays', false), ('leaves', 'Leaves', 'quartz leaves', false)`;
    for (const slug of ["stays", "leaves"]) {
      await admin.sql`insert into search_passages (source_type, source_id, url, title, text, audience)
        values ('project', ${slug}, ${`/projects/${slug}`}, ${slug}, ${`quartz ${slug}`}, 'public')`;
    }
    await admin.sql`insert into search_passages (source_type, source_id, url, title, text, audience)
      values ('essay', 'leaves', '/writing/leaves', 'Essay', 'quartz essay', 'public')`;
  }, 120_000);

  afterAll(async () => {
    await closeAll();
    await maintenance?.unsafe(`drop database if exists ${scratch} with (force)`);
    await maintenance?.end({ timeout: 5 });
  });

  test("a project hidden in the admin is no longer searchable, and other sources stay", async () => {
    expect(await visible()).toEqual(["essay:leaves", "project:leaves", "project:stays"]);
    await admin.sql`update projects set hidden = true where slug = 'leaves'`;
    expect(await afterProjectSave(admin)).toBe(1);
    expect(await visible()).toEqual(["essay:leaves", "project:stays"]);
    const kinds =
      await admin.sql`select source_type from search_passages where source_id = 'leaves'`;
    expect(kinds.map((r) => r.source_type)).toEqual(["essay"]);
  });

  test("a withdrawn project goes too, and a second prune finds nothing", async () => {
    await admin.sql`update projects set withdrawn_at = now() where slug = 'stays'`;
    expect(await pruneProjectPassages(admin)).toBe(1);
    expect(await visible()).toEqual(["essay:leaves"]);
    expect(await pruneProjectPassages(admin)).toBe(0);
  });

  test("a failure is swallowed so the save keeps its answer", async () => {
    const broken = { sql: () => Promise.reject(new Error("boom")) } as unknown as Connection;
    expect(await afterProjectSave(broken)).toBeNull();
  });
});
