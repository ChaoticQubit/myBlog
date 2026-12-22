import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { getTableConfig, getViewConfig } from "drizzle-orm/pg-core";
import postgres from "postgres";
import { migrate, ROLE_LIMITS, realRun } from "../../../scripts/db.ts";
import { assertRole, type Connection, closeAll, connect, type Env, type Role } from "./client.ts";
import { tables, views } from "./schema.ts";

const adminUrl = process.env.DATABASE_URL_LOCAL ?? "";
const passwords: Record<Role, string> = {
  web_reader: process.env.WEB_READER_PASSWORD ?? "",
  indexer: process.env.INDEXER_PASSWORD ?? "",
  owner_admin: process.env.OWNER_ADMIN_PASSWORD ?? "",
};
const required = process.env.REQUIRE_DB === "1";

async function reachable(): Promise<string> {
  if (adminUrl === "") return "DATABASE_URL_LOCAL is not set";
  const missing = Object.entries(passwords).filter(([, v]) => v === "");
  if (missing.length > 0)
    return `${missing.map(([k]) => `${k.toUpperCase()}_PASSWORD`).join(", ")} not set`;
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
if (skipReason !== "") {
  const message = `rls.test.ts skipped: ${skipReason}. Start the stack and run bun run test:db.`;
  if (required) throw new Error(message);
  console.warn(message);
}

const scratch = `rls_${randomBytes(6).toString("hex")}`;
const root = join(import.meta.dir, "../../..");

function urlFor(user: string, password: string, database: string): string {
  const url = new URL(adminUrl);
  url.username = user;
  url.password = password;
  url.pathname = `/${database}`;
  return url.toString();
}

const roleEnv: Env =
  skipReason !== ""
    ? {}
    : {
        DATABASE_URL_WEB_READER: urlFor("web_reader", passwords.web_reader, scratch),
        DATABASE_URL_INDEXER: urlFor("indexer", passwords.indexer, scratch),
        DATABASE_URL_OWNER_ADMIN: urlFor("owner_admin", passwords.owner_admin, scratch),
      };

let scratchAdminUrl = "";
let maintenance: postgres.Sql;
let superSql: postgres.Sql;
let web: Connection;
let indexer: Connection;
let admin: Connection;

async function failsWith(code: string, run: () => PromiseLike<unknown>): Promise<void> {
  let thrown: unknown;
  try {
    await run();
  } catch (error) {
    thrown = error;
  }
  expect(thrown, "statement should have failed").toBeDefined();
  expect((thrown as { code?: string }).code).toBe(code);
}

function vec(index: number): string {
  const values = new Array<number>(384).fill(0);
  values[index] = 1;
  return `[${values.join(",")}]`;
}

async function writableColumns(): Promise<Map<string, string>> {
  const rows = await superSql`select distinct on (c.relname) c.relname as t, a.attname as col
    from pg_attribute a join pg_class c on c.oid = a.attrelid
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','v') and a.attnum > 0
      and not a.attisdropped and a.attidentity = '' and a.attgenerated = ''
    order by c.relname, a.attnum`;
  return new Map(rows.map((r) => [r.t as string, r.col as string]));
}

const PDF = (label: string) => Buffer.from(`%PDF-1.4\n% ${label}\n%%EOF\n`);

const APP_TABLES = [
  "contact_links",
  "sync_batches",
  "repositories",
  "projects",
  "project_articles",
  "media_entries",
  "resume_pdfs",
  "persona_versions",
  "persona_facts",
  "search_passages",
  "settings",
  "chat_budget",
  "audit_events",
  "articles",
  "article_sources",
  "article_notes",
  "article_updates",
  "article_revisions",
  "notes_unfinished",
  "profile",
  "resume_entries",
  "pages",
  "blobs",
  "media_assets",
  "media_variants",
  "snapshots",
  "releases",
  "live_items",
  "release_items",
  "snapshot_passages",
  "schema_migrations",
];
const PUBLIC_VIEWS = [
  "public_contact_links",
  "public_projects",
  "public_project_articles",
  "public_media",
  "active_resume_pdf",
  "public_persona_version",
  "public_persona_facts",
  "public_search_passages",
  "public_settings",
  "public_items",
  "public_blobs",
  "public_release",
];

async function seed(): Promise<void> {
  const s = admin.sql;
  await s`insert into sync_batches (status) values ('complete')`;
  await s`insert into repositories (github_id, owner, name, full_name, html_url, description, language, topics, observed_visibility)
    values (1, 'o', 'alpha', 'o/alpha', 'https://github.com/o/alpha', 'Alpha repo', 'TypeScript', '{a,b}', 'public'),
           (2, 'o', 'secret', 'o/secret', 'https://github.com/o/secret', 'Secret repo', null, '{}', 'private'),
           (3, 'o', 'gamma', 'o/gamma', 'https://github.com/o/gamma', 'Gamma repo', null, '{}', 'public'),
           (4, 'o', 'delta', 'o/delta', 'https://github.com/o/delta', 'Delta repo', null, '{}', 'public')`;
  await s`insert into projects (slug, repository_id, hidden, title_override) values ('alpha', 1, false, 'Alpha Title')`;
  await s`insert into projects (slug, repository_id) values ('gamma-hidden', 3)`;
  await s`insert into projects (slug, repository_id, hidden) values ('secret-repo', 2, false)`;
  await s`insert into projects (slug, repository_id, hidden, withdrawn_at) values ('delta-withdrawn', 4, false, now())`;
  await s`insert into projects (slug, hidden, summary_override) values ('no-repo', false, 'Standalone')`;
  await s`insert into project_articles (project_id, article_slug) select id, 'essay-public' from projects where slug = 'alpha'`;
  await s`insert into project_articles (project_id, article_slug) select id, 'essay-hidden' from projects where slug = 'gamma-hidden'`;
  await s`insert into media_entries (kind, title, creator, private, finished_on) values
    ('book', 'Public Book', 'A', false, '2026-01-02'),
    ('film', 'Private Film', 'B', true, '2026-02-03'),
    ('game', 'Default Game', 'C', default, null),
    ('game', 'Public Game', 'D', false, '2026-03-04')`;
  await s`insert into contact_links (kind, label, url, public) values
    ('github', 'GitHub', 'https://github.com/o', true),
    ('email', 'Email', 'mailto:hidden@example.com', false)`;
  await s`insert into resume_pdfs (filename, content, approved_at) values ('old.pdf', ${PDF("old")}, now())`;
  await s`insert into resume_pdfs (filename, content) values ('draft.pdf', ${PDF("draft")})`;
  await s`insert into resume_pdfs (filename, content, approved_at, active, activated_at) values ('live.pdf', ${PDF("live")}, now(), true, now())`;
  await s`insert into persona_versions (voice, published, published_at) values ('draft voice', false, null), ('live voice', true, now())`;
  await s`insert into persona_facts (label, body, audience, approved_at, expires_at, revoked_at, effective_from, effective_to) values
    ('ok', 'ok body', 'public', now() - interval '1 hour', null, null, null, null),
    ('unapproved', 'x', 'public', null, null, null, null, null),
    ('private-audience', 'x', 'private', now() - interval '1 hour', null, null, null, null),
    ('expired', 'x', 'public', now() - interval '2 hour', now() - interval '1 hour', null, null, null),
    ('revoked', 'x', 'public', now() - interval '2 hour', null, now() - interval '1 hour', null, null),
    ('not-yet', 'x', 'public', now() - interval '2 hour', null, null, now() + interval '1 day', null),
    ('ended', 'x', 'public', now() - interval '2 hour', null, null, null, now() - interval '1 hour'),
    ('future-approval', 'x', 'public', now() + interval '1 day', null, null, null, null)`;
  await s`insert into search_passages (source_type, source_id, anchor, url, title, text, audience, embedding, embedding_version) values
    ('project', 'troupekit', '', '/projects/troupekit', 'Troupekit', 'A toolkit for restarting a worker that was killed halfway through.', 'public', ${vec(0)}::extensions.vector, 'gte-small'),
    ('essay', 'restart', 'worker', '/writing/restart#worker', 'Restarting workers', 'The second process takes the same path and run identity.', 'public', ${vec(1)}::extensions.vector, 'gte-small'),
    ('fact', 'f1', '', '/about', 'Chat only', 'zeppelinfact is reachable only through chat.', 'chat', ${vec(2)}::extensions.vector, 'gte-small'),
    ('page', 'draft', '', '/writing/draft', 'Unpublished Draft', 'zeppelindraft secret title.', 'private', ${vec(3)}::extensions.vector, 'gte-small'),
    ('page', 'old', '', '/writing/old', 'Withdrawn', 'zeppelinold withdrawn text.', 'public', ${vec(4)}::extensions.vector, 'gte-small')`;
  await s`update search_passages set valid = false where source_id = 'old'`;
  await s`update settings set value = 'true' where key = 'ai_enabled'`;
}

function migrateScratch(scratchAdmin: string): void {
  const logs: string[] = [];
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
      log: (line) => logs.push(line),
    },
    "local",
    "packages/db/migrations",
  );
}

describe.skipIf(skipReason !== "")("row level security against the live database", () => {
  beforeAll(async () => {
    maintenance = postgres(adminUrl, { max: 1, onnotice: () => {} });
    await maintenance.unsafe(`create database ${scratch}`);
    const scratchAdmin = urlFor(
      decodeURIComponent(new URL(adminUrl).username),
      decodeURIComponent(new URL(adminUrl).password),
      scratch,
    );
    scratchAdminUrl = scratchAdmin;
    superSql = postgres(scratchAdmin, { max: 2, onnotice: () => {} });
    await superSql.unsafe(`do $$ declare r text; begin
      foreach r in array array['anon','authenticated','service_role'] loop
        if exists (select from pg_roles where rolname = r) then
          execute format('alter default privileges in schema public grant all on tables to %I', r);
          execute format('alter default privileges in schema public grant all on sequences to %I', r);
          execute format('alter default privileges in schema public grant all on functions to %I', r);
        end if;
      end loop;
    end $$`);
    await maintenance`select extensions.pg_stat_statements_reset()`;
    migrateScratch(scratchAdmin);
    web = connect("web_reader", roleEnv);
    indexer = connect("indexer", roleEnv);
    admin = connect("owner_admin", roleEnv);
    await seed();
  }, 120_000);

  afterAll(async () => {
    await closeAll();
    await superSql?.end({ timeout: 5 });
    await maintenance?.unsafe(`drop database if exists ${scratch} with (force)`);
    await maintenance?.end({ timeout: 5 });
  });

  describe("roles and defaults", () => {
    test("each pool connects as its own role", async () => {
      for (const connection of [web, indexer, admin]) await assertRole(connection);
    });

    test("an env that wires the wrong role is caught", async () => {
      const wrong = connect("web_reader", {
        ...roleEnv,
        DATABASE_URL_WEB_READER: roleEnv.DATABASE_URL_OWNER_ADMIN,
      });
      await expect(assertRole(wrong)).rejects.toThrow();
      await wrong.close();
    });

    test("no role can bypass row level security or is a superuser", async () => {
      const rows = await superSql`select rolname, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole
        from pg_roles where rolname in ('web_reader','indexer','owner_admin')`;
      expect(rows.length).toBe(3);
      for (const r of rows) {
        expect([r.rolname, r.rolsuper, r.rolbypassrls, r.rolcreatedb, r.rolcreaterole]).toEqual([
          r.rolname,
          false,
          false,
          false,
          false,
        ]);
      }
    });

    test("row level security is enabled and forced on every public table", async () => {
      const rows = await superSql`select relname, relrowsecurity, relforcerowsecurity from pg_class
        where relnamespace = 'public'::regnamespace and relkind = 'r' order by relname`;
      expect(rows.map((r) => r.relname)).toEqual([...APP_TABLES].sort());
      for (const r of rows)
        expect([r.relname, r.relrowsecurity, r.relforcerowsecurity]).toEqual([
          r.relname,
          true,
          true,
        ]);
    });

    test("nothing is granted to PUBLIC or the stock Supabase roles", async () => {
      const grants =
        await superSql`select table_name, grantee from information_schema.role_table_grants
        where table_schema = 'public' and grantee in ('PUBLIC','anon','authenticated','service_role')`;
      expect(grants.length).toBe(0);
      const fns = await superSql`select p.proname from pg_proc p
        where p.pronamespace = 'public'::regnamespace
          and (p.proacl is null or exists (select 1 from aclexplode(p.proacl) a
            where a.grantee = 0 or a.grantee in (select oid from pg_roles
              where rolname in ('anon','authenticated','service_role'))))`;
      expect(fns.length).toBe(0);
    });

    test("objects created by later migrations start with no grants to PUBLIC or the stock roles", async () => {
      const stock = await superSql`select count(*)::int as n from pg_roles
        where rolname in ('anon','authenticated','service_role')`;
      expect(stock[0]?.n, "the stock roles exist in this image").toBe(3);
      await superSql.unsafe(`create table public.later_t (id int);
        create function public.later_f() returns int language sql as 'select 1'`);
      try {
        const t = await superSql`select count(*)::int as n from information_schema.role_table_grants
          where table_name = 'later_t' and grantee in ('PUBLIC','anon','authenticated','service_role')`;
        expect(t[0]?.n).toBe(0);
        const f =
          await superSql`select count(*)::int as n from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
          where p.proname = 'later_f' and (a.grantee = 0 or a.grantee in (select oid from pg_roles
            where rolname in ('anon','authenticated','service_role')))`;
        expect(f[0]?.n).toBe(0);
      } finally {
        await superSql.unsafe("drop table public.later_t; drop function public.later_f()");
      }
    });

    test("the schema extensions holds vector and pg_trgm", async () => {
      const rows = await superSql`select e.extname, n.nspname from pg_extension e
        join pg_namespace n on n.oid = e.extnamespace where e.extname in ('vector','pg_trgm') order by 1`;
      expect(rows.map((r) => [r.extname, r.nspname])).toEqual([
        ["pg_trgm", "extensions"],
        ["vector", "extensions"],
      ]);
    });
  });

  describe("web_reader reads only public data", () => {
    test("projects: hidden, withdrawn, private-repo and unlisted rows are absent", async () => {
      const rows =
        await web.sql`select slug, title, summary, repository_url from public_projects order by slug`;
      expect(rows.map((r) => r.slug)).toEqual(["alpha", "no-repo"]);
      expect(rows[0]).toMatchObject({
        title: "Alpha Title",
        summary: "Alpha repo",
        repository_url: "https://github.com/o/alpha",
      });
      expect(rows[1]).toMatchObject({ title: "no-repo", summary: "Standalone" });
    });

    test("projects: featured defaults to false and the view exposes it", async () => {
      const rows = await web.sql`select slug, featured from public_projects order by slug`;
      expect(rows.map((r) => [r.slug, r.featured])).toEqual([
        ["alpha", false],
        ["no-repo", false],
      ]);
      await admin.sql`update projects set featured = true where slug = 'no-repo'`;
      try {
        const after = await web.sql`select featured from public_projects where slug = 'no-repo'`;
        expect(after[0]?.featured).toBe(true);
      } finally {
        await admin.sql`update projects set featured = false where slug = 'no-repo'`;
      }
    });

    test("projects.featured is not null", async () => {
      await failsWith(
        "23502",
        () => admin.sql`update projects set featured = null where slug = 'alpha'`,
      );
    });

    test("project articles follow project visibility", async () => {
      const rows = await web.sql`select article_slug from public_project_articles`;
      expect(rows.map((r) => r.article_slug)).toEqual(["essay-public"]);
    });

    test("media: private entries are absent and new entries default to private", async () => {
      const rows = await web.sql`select title from public_media order by title`;
      expect(rows.map((r) => r.title)).toEqual(["Public Book", "Public Game"]);
    });

    test("media: the view exposes position and orders by position, start date and numeric id desc", async () => {
      await superSql`update media_entries set position = 5 where title = 'Public Book'`;
      await superSql`update media_entries set position = 1, started_on = '2026-01-01' where title = 'Public Game'`;
      try {
        const rows = await web.sql`select title, position from public_media`;
        expect(rows.map((r) => [r.title, r.position])).toEqual([
          ["Public Game", 1],
          ["Public Book", 5],
        ]);
      } finally {
        await superSql`update media_entries set position = 0, started_on = null where title in ('Public Book', 'Public Game')`;
      }
    });

    test("media: ties on position and start date list the newest id first, by number", async () => {
      await superSql`insert into media_entries (kind, title, private, position)
        select 'book', 'Tie ' || n, false, 7 from generate_series(1, 12) as n`;
      try {
        const rows = await web.sql`select title from public_media where position = 7`;
        expect(rows.map((r) => r.title)).toEqual(
          Array.from({ length: 12 }, (_, i) => `Tie ${12 - i}`),
        );
      } finally {
        await superSql`delete from media_entries where title like 'Tie %'`;
      }
    });

    test("media: a position outside 0 to 9999 is refused", async () => {
      await failsWith(
        "23514",
        () =>
          admin.sql`insert into media_entries (kind, title, position) values ('book', 'x', 10000)`,
      );
      await failsWith(
        "23514",
        () => admin.sql`insert into media_entries (kind, title, position) values ('book', 'x', -1)`,
      );
    });

    test("contact links: only public ones", async () => {
      const rows = await web.sql`select label from public_contact_links`;
      expect(rows.map((r) => r.label)).toEqual(["GitHub"]);
    });

    test("persona facts: unapproved, private, expired, revoked and out-of-window facts are absent", async () => {
      const rows = await web.sql`select label from public_persona_facts`;
      expect(rows.map((r) => r.label)).toEqual(["ok"]);
    });

    test("persona version: only the published one", async () => {
      const rows = await web.sql`select voice from public_persona_version`;
      expect(rows.map((r) => r.voice)).toEqual(["live voice"]);
    });

    test("résumé: only the active approved PDF, with its bytes and checksum", async () => {
      const rows =
        await web.sql`select filename, content, sha256, size_bytes from active_resume_pdf`;
      expect(rows.length).toBe(1);
      expect(rows[0]?.filename).toBe("live.pdf");
      expect(Buffer.from(rows[0]?.content).equals(PDF("live"))).toBe(true);
      expect(rows[0]?.size_bytes).toBe(PDF("live").length);
      expect(rows[0]?.sha256).toMatch(/^[0-9a-f]{64}$/);
    });

    test("search passages: only public, valid ones, and no embedding or tsvector column", async () => {
      const rows = await web.sql`select source_id from public_search_passages order by source_id`;
      expect(rows.map((r) => r.source_id)).toEqual(["restart", "troupekit"]);
      const cols = await superSql`select column_name from information_schema.columns
        where table_name = 'public_search_passages'`;
      expect(cols.map((c) => c.column_name)).not.toContain("embedding");
      expect(cols.map((c) => c.column_name)).not.toContain("tsv");
    });

    test("settings: only keys marked public", async () => {
      const rows = await web.sql`select key, value from public_settings`;
      expect(rows.map((r) => r.key)).toEqual(["ai_enabled"]);
    });

    test("every base table is unreadable", async () => {
      for (const t of APP_TABLES) {
        await failsWith("42501", () => web.sql.unsafe(`select * from public.${t}`));
      }
    });

    test("every insert, update and delete fails on tables and views", async () => {
      const writable = await writableColumns();
      for (const t of APP_TABLES) {
        const col = writable.get(t) ?? "";
        expect(col, `${t} has a writable column`).not.toBe("");
        await failsWith("42501", () => web.sql.unsafe(`insert into public.${t} default values`));
        await failsWith("42501", () => web.sql.unsafe(`update public.${t} set ${col} = ${col}`));
        await failsWith("42501", () => web.sql.unsafe(`delete from public.${t}`));
      }
      for (const v of PUBLIC_VIEWS) {
        const priv = await superSql`select
          has_table_privilege('web_reader', ${`public.${v}`}, 'SELECT') as s,
          has_table_privilege('web_reader', ${`public.${v}`}, 'INSERT') as i,
          has_table_privilege('web_reader', ${`public.${v}`}, 'UPDATE') as u,
          has_table_privilege('web_reader', ${`public.${v}`}, 'DELETE') as d`;
        expect(priv[0]).toEqual({ s: true, i: false, u: false, d: false });
        await expect(
          Promise.resolve(web.sql.unsafe(`insert into public.${v} default values`)),
        ).rejects.toThrow();
        await expect(Promise.resolve(web.sql.unsafe(`delete from public.${v}`))).rejects.toThrow();
      }
    });

    test("cannot create objects or call the trigger function", async () => {
      await failsWith("42501", () => web.sql.unsafe("create table public.x (a int)"));
      await failsWith("42501", () =>
        web.sql.unsafe("create function public.x() returns int language sql as 'select 1'"),
      );
      await failsWith("42501", () => web.sql.unsafe("select public.set_updated_at()"));
    });
  });

  describe("indexer", () => {
    test("writes search_passages, and of live passages only the vectors", async () => {
      await indexer.sql`insert into search_passages (source_type, source_id, url, title, text, audience, embedding, embedding_version)
        values ('page', 'idx', '/idx', 'Indexed', 'indexed text', 'public', ${vec(5)}::extensions.vector, 'gte-small')`;
      await indexer.sql`update search_passages set valid = false where source_id = 'idx'`;
      const rows =
        await indexer.sql`select count(*)::int as n from search_passages where source_id = 'idx'`;
      expect(rows[0]?.n).toBe(1);
      await indexer.sql`delete from search_passages where source_id = 'idx'`;
      const writable = await writableColumns();
      await indexer.sql`update snapshot_passages set embedding = null, embedding_version = null`;
      for (const run of [
        "update snapshot_passages set text = text",
        "insert into snapshot_passages default values",
        "delete from snapshot_passages",
      ]) {
        await failsWith("42501", () => indexer.sql.unsafe(run));
      }
      const others = ["search_passages", "snapshot_passages"];
      for (const t of APP_TABLES.filter((n) => !others.includes(n))) {
        const col = writable.get(t) ?? "";
        await failsWith("42501", () => indexer.sql.unsafe(`select * from public.${t}`));
        await failsWith("42501", () =>
          indexer.sql.unsafe(`insert into public.${t} default values`),
        );
        await failsWith("42501", () =>
          indexer.sql.unsafe(`update public.${t} set ${col} = ${col}`),
        );
        await failsWith("42501", () => indexer.sql.unsafe(`delete from public.${t}`));
      }
      for (const v of PUBLIC_VIEWS) {
        await failsWith("42501", () => indexer.sql.unsafe(`select * from public.${v}`));
      }
    });

    test("a public passage the indexer writes is searchable and an invalid audience is rejected", async () => {
      await failsWith(
        "23514",
        () =>
          indexer.sql`insert into search_passages (source_type, source_id, url, title, text, audience)
          values ('page', 'bad', '/bad', 'Bad', 'bad', 'everyone')`,
      );
      await failsWith(
        "23514",
        () =>
          indexer.sql`insert into search_passages (source_type, source_id, url, title, text, audience)
          values ('page', 'bad', 'javascript:alert(1)', 'Bad', 'bad', 'public')`,
      );
    });
  });

  describe("owner_admin", () => {
    test("sees hidden, private and inactive rows", async () => {
      const counts = await admin.sql`select
        (select count(*)::int from projects) as projects,
        (select count(*)::int from media_entries) as media,
        (select count(*)::int from persona_facts) as facts,
        (select count(*)::int from resume_pdfs) as pdfs,
        (select count(*)::int from search_passages) as passages`;
      expect(counts[0]).toEqual({ projects: 5, media: 4, facts: 8, pdfs: 3, passages: 5 });
    });

    test("updates stamp updated_at through the trigger", async () => {
      const before = await admin.sql`select updated_at from projects where slug = 'alpha'`;
      await new Promise((r) => setTimeout(r, 15));
      await admin.sql`update projects set position = 3 where slug = 'alpha'`;
      const after = await admin.sql`select updated_at from projects where slug = 'alpha'`;
      expect(new Date(after[0]?.updated_at).getTime()).toBeGreaterThan(
        new Date(before[0]?.updated_at).getTime(),
      );
    });

    test("audit events are append only", async () => {
      await admin.sql`insert into audit_events (action, detail) values ('test', '{}')`;
      await failsWith("42501", () => admin.sql`update audit_events set action = 'x'`);
      await failsWith("42501", () => admin.sql`delete from audit_events`);
    });

    test("a new project starts hidden and a new media entry starts private", async () => {
      await admin.sql`insert into projects (slug) values ('fresh')`;
      await admin.sql`insert into media_entries (kind, title) values ('book', 'Fresh')`;
      const p = await admin.sql`select hidden from projects where slug = 'fresh'`;
      const m = await admin.sql`select private from media_entries where title = 'Fresh'`;
      expect([p[0]?.hidden, m[0]?.private]).toEqual([true, true]);
      const visible = await web.sql`select slug from public_projects where slug = 'fresh'`;
      expect(visible.length).toBe(0);
      await admin.sql`delete from projects where slug = 'fresh'`;
      await admin.sql`delete from media_entries where title = 'Fresh'`;
    });

    test("input rules reject bad data at the boundary", async () => {
      await failsWith("23514", () => admin.sql`insert into projects (slug) values ('Bad Slug')`);
      await failsWith(
        "23514",
        () => admin.sql`insert into media_entries (kind, title) values ('song', 'x')`,
      );
      await failsWith(
        "23514",
        () =>
          admin.sql`insert into media_entries (kind, title, url) values ('book', 'x', 'javascript:alert(1)')`,
      );
      await failsWith(
        "23514",
        () =>
          admin.sql`insert into contact_links (kind, label, url) values ('web', 'x', 'http://insecure.example')`,
      );
      await failsWith(
        "23514",
        () =>
          admin.sql`insert into resume_pdfs (filename, content) values ('x.pdf', ${Buffer.from("not a pdf at all")})`,
      );
      await failsWith(
        "23514",
        () =>
          admin.sql`insert into persona_facts (label, body, audience) values ('x', 'y', 'world')`,
      );
    });
  });

  describe("one active résumé PDF", () => {
    test("a second active PDF is rejected", async () => {
      await failsWith(
        "23505",
        () =>
          admin.sql`update resume_pdfs set active = true, activated_at = now() where filename = 'old.pdf'`,
      );
      await failsWith(
        "23505",
        () =>
          admin.sql`insert into resume_pdfs (filename, content, approved_at, active, activated_at)
          values ('second.pdf', ${PDF("second")}, now(), true, now())`,
      );
    });

    test("an unapproved PDF cannot be active", async () => {
      await failsWith(
        "23514",
        () =>
          admin.sql`insert into resume_pdfs (filename, content, active, activated_at)
          values ('unapproved.pdf', ${PDF("u")}, true, now())`,
      );
    });

    test("switching the active PDF in one transaction works and the public view follows", async () => {
      await admin.sql.begin(async (tx) => {
        await tx`update resume_pdfs set active = false where filename = 'live.pdf'`;
        await tx`update resume_pdfs set active = true, activated_at = now() where filename = 'old.pdf'`;
      });
      expect(
        (await web.sql`select filename from active_resume_pdf`).map((r) => r.filename),
      ).toEqual(["old.pdf"]);
      await admin.sql.begin(async (tx) => {
        await tx`update resume_pdfs set active = false where filename = 'old.pdf'`;
        await tx`update resume_pdfs set active = true where filename = 'live.pdf'`;
      });
      expect(
        (await web.sql`select filename from active_resume_pdf`).map((r) => r.filename),
      ).toEqual(["live.pdf"]);
    });

    test("deactivating every PDF leaves nothing public", async () => {
      await admin.sql`update resume_pdfs set active = false where active`;
      expect((await web.sql`select 1 from active_resume_pdf`).length).toBe(0);
      await admin.sql`update resume_pdfs set active = true where filename = 'live.pdf'`;
    });
  });

  describe("search_passages_query", () => {
    test("exact name finds the project through full text and fuzzy matching", async () => {
      const rows = await web.sql`select source_id, method from search_passages_query('troupekit')`;
      expect(rows.some((r) => r.source_id === "troupekit" && r.method === "fulltext")).toBe(true);
      expect(rows.some((r) => r.source_id === "troupekit" && r.method === "fuzzy")).toBe(true);
    });

    test("a typo is still found by fuzzy matching", async () => {
      const rows = await web.sql`select source_id from search_passages_query('troupkit')`;
      expect(rows.map((r) => r.source_id)).toContain("troupekit");
    });

    test("a paraphrase is found by words and by the embedding", async () => {
      const without =
        await web.sql`select source_id from search_passages_query('worker killed halfway')`;
      expect(without.map((r) => r.source_id)).toContain("troupekit");
      const semantic =
        await web.sql`select source_id, method from search_passages_query('unrelated words', ${vec(1)}, 5)
        where method = 'semantic' order by 1`;
      expect(semantic[0]?.source_id).toBe("restart");
    });

    test("chat-only, private and invalid passages never come back, by text or by embedding", async () => {
      for (const q of [
        "zeppelinfact",
        "zeppelindraft",
        "zeppelinold",
        "Unpublished Draft",
        "Chat only",
      ]) {
        const rows = await web.sql`select source_id from search_passages_query(${q})`;
        expect(rows.length).toBe(0);
      }
      for (const i of [2, 3, 4]) {
        const rows =
          await web.sql`select source_id from search_passages_query('zzzz', ${vec(i)}, 50)
          where source_id in ('f1','draft','old')`;
        expect(rows.length).toBe(0);
      }
    });

    test("blank queries return nothing and the limit is clamped", async () => {
      expect((await web.sql`select 1 from search_passages_query('   ')`).length).toBe(0);
      const rows = await web.sql`select 1 from search_passages_query('troupekit', null, 100000)`;
      expect(rows.length).toBeLessThanOrEqual(150);
    });

    test("a withdrawn passage disappears the moment it is invalidated", async () => {
      await admin.sql`update search_passages set valid = false where source_id = 'troupekit'`;
      expect((await web.sql`select 1 from search_passages_query('troupekit')`).length).toBe(0);
      expect(
        (await web.sql`select 1 from public_search_passages where source_id = 'troupekit'`).length,
      ).toBe(0);
      await admin.sql`update search_passages set valid = true where source_id = 'troupekit'`;
    });
  });

  describe("chat_budget_take", () => {
    async function configure(global: number, visitor: number, enabled = true): Promise<void> {
      await admin.sql`delete from chat_budget`;
      await admin.sql`update settings set value = ${JSON.stringify(global)}::jsonb where key = 'chat_budget_global_per_hour'`;
      await admin.sql`update settings set value = ${JSON.stringify(visitor)}::jsonb where key = 'chat_budget_visitor_per_hour'`;
      await admin.sql`update settings set value = ${JSON.stringify(enabled)}::jsonb where key = 'ai_enabled'`;
    }
    const take = async (visitor: string) =>
      (await web.sql`select chat_budget_take(${visitor}) as ok`)[0]?.ok as boolean;

    test("a visitor is held to the visitor limit", async () => {
      await configure(100, 2);
      expect([
        await take("visitor-one"),
        await take("visitor-one"),
        await take("visitor-one"),
      ]).toEqual([true, true, false]);
      expect(await take("visitor-two")).toBe(true);
    });

    test("everyone together is held to the global limit and a refused visitor keeps no unit", async () => {
      await configure(3, 2);
      expect([
        await take("visitor-one"),
        await take("visitor-one"),
        await take("visitor-two"),
      ]).toEqual([true, true, true]);
      expect(await take("visitor-three")).toBe(false);
      const rows = await admin.sql`select scope, requests from chat_budget order by scope`;
      expect(rows.map((r) => [r.scope, r.requests])).toEqual([
        ["global", 3],
        ["visitor:visitor-one", 2],
        ["visitor:visitor-two", 1],
      ]);
    });

    test("a visitor refused at their own limit gives the global unit back", async () => {
      await configure(10, 1);
      expect(await take("visitor-one")).toBe(true);
      expect(await take("visitor-one")).toBe(false);
      const g = await admin.sql`select requests from chat_budget where scope = 'global'`;
      expect(g[0]?.requests).toBe(1);
    });

    test("parallel calls never exceed the global limit", async () => {
      await configure(5, 50);
      const results = await Promise.all(
        Array.from({ length: 24 }, (_, i) => take(`parallel-${i}`)),
      );
      expect(results.filter(Boolean).length).toBe(5);
      const g = await admin.sql`select requests from chat_budget where scope = 'global'`;
      expect(g[0]?.requests).toBe(5);
    });

    test("the kill switch refuses everything and spends nothing", async () => {
      await configure(100, 100, false);
      expect(await take("visitor-one")).toBe(false);
      expect((await admin.sql`select 1 from chat_budget`).length).toBe(0);
    });

    test("a zero or malformed limit refuses", async () => {
      await configure(0, 5);
      expect(await take("visitor-one")).toBe(false);
      await configure(5, 5);
      await admin.sql`update settings set value = '"many"' where key = 'chat_budget_visitor_per_hour'`;
      expect(await take("visitor-one")).toBe(true);
    });

    test("a malformed visitor key is an error", async () => {
      await configure(10, 10);
      for (const bad of ["short", "has space here", "x".repeat(65), "semi;colon;key"]) {
        await failsWith("22023", () => web.sql`select chat_budget_take(${bad})`);
      }
    });

    test("old windows are purged", async () => {
      await configure(10, 10);
      await admin.sql`insert into chat_budget (scope, window_start, requests) values ('global', now() - interval '3 days', 4)`;
      await take("visitor-one");
      const old =
        await admin.sql`select 1 from chat_budget where window_start < now() - interval '2 days'`;
      expect(old.length).toBe(0);
    });
  });

  describe("role hardening", () => {
    const expectedConfig = async (role: "web_reader" | "indexer"): Promise<string[]> => {
      const limits = ROLE_LIMITS[role];
      const [priv] =
        await superSql`select has_parameter_privilege(current_user, 'temp_file_limit', 'SET') as ok`;
      const entries = limits.settings.map(([k, v]) => `${k}=${v}`);
      if (priv?.ok) entries.push(`temp_file_limit=${limits.tempFileLimit}`);
      return entries.sort();
    };
    const liveConfig = async (role: string): Promise<string[]> => {
      const rows =
        await superSql`select coalesce(rolconfig, '{}') as c from pg_roles where rolname = ${role}`;
      return [...((rows[0]?.c as string[]) ?? [])].sort();
    };
    const asRole = (role: Role, password: string) =>
      postgres(urlFor(role, password, scratch), { max: 1, onnotice: () => {} });

    test("role passwords never reach pg_stat_statements as plaintext", async () => {
      for (const [role, password] of Object.entries(passwords)) {
        const rows = await maintenance`select count(*)::int as n from extensions.pg_stat_statements
          where query like ${`%${password}%`}`;
        expect([role, rows[0]?.n]).toEqual([role, 0]);
      }
    });

    test("the login still works with the verifier", async () => {
      for (const connection of [web, indexer, admin]) await assertRole(connection);
    });

    test("connection limits and per-role settings are in place", async () => {
      const rows = await superSql`select rolname, rolconnlimit from pg_roles
        where rolname in ('web_reader','indexer','owner_admin') order by rolname`;
      expect(rows.map((r) => [r.rolname, r.rolconnlimit])).toEqual([
        ["indexer", ROLE_LIMITS.indexer.connectionLimit],
        ["owner_admin", -1],
        ["web_reader", ROLE_LIMITS.web_reader.connectionLimit],
      ]);
      expect(await liveConfig("web_reader")).toEqual(await expectedConfig("web_reader"));
      expect(await liveConfig("indexer")).toEqual(await expectedConfig("indexer"));
    });

    test("app roles cannot create temporary tables", async () => {
      await failsWith("42501", () => web.sql`create temp table t (id int)`);
      await failsWith("42501", () => indexer.sql`create temp table t (id int)`);
    });

    test("a public fact passage cannot exist, so an expired fact is never readable", async () => {
      await failsWith(
        "23514",
        () => indexer.sql`insert into search_passages (source_type, source_id, url, title, text, audience)
          values ('fact', 'expired', '/about', 'Gone', 'EXPIRED-FACT-BODY', 'public')`,
      );
      await failsWith(
        "23514",
        () => indexer.sql`update search_passages set audience = 'public' where source_id = 'f1'`,
      );
      const rows =
        await web.sql`select count(*)::int as n from public_search_passages where source_type = 'fact'`;
      expect(rows[0]?.n).toBe(0);
    });

    test("a role that changes its own password and limits is put back by the next migrate", async () => {
      const attacker = asRole("web_reader", passwords.web_reader);
      try {
        await attacker.unsafe("alter role web_reader set statement_timeout = 0");
        await attacker.unsafe("alter role web_reader set idle_in_transaction_session_timeout = 0");
        await attacker.unsafe("alter role web_reader set work_mem = '2GB'");
        await attacker.unsafe(`alter role web_reader in database ${scratch} set lock_timeout = 0`);
        await attacker.unsafe("alter role web_reader set search_path = pg_temp, public");
        await attacker.unsafe("alter role web_reader password 'attacker-chosen-password-123'");
      } finally {
        await attacker.end({ timeout: 2 });
      }
      expect(await liveConfig("web_reader")).not.toEqual(await expectedConfig("web_reader"));
      const locked = asRole("web_reader", passwords.web_reader);
      await expect(locked`select 1`).rejects.toThrow();
      await locked.end({ timeout: 2 });

      migrateScratch(scratchAdminUrl);

      expect(await liveConfig("web_reader")).toEqual(await expectedConfig("web_reader"));
      const back = asRole("web_reader", passwords.web_reader);
      expect((await back`select current_user`)[0]?.current_user).toBe("web_reader");
      await back.end({ timeout: 2 });
    });

    test("drift to BYPASSRLS or a membership is caught by migrate", async () => {
      await superSql.unsafe("alter role web_reader bypassrls inherit");
      migrateScratch(scratchAdminUrl);
      let [row] =
        await superSql`select rolbypassrls, rolinherit from pg_roles where rolname = 'web_reader'`;
      expect([row?.rolbypassrls, row?.rolinherit]).toEqual([false, false]);

      await superSql.unsafe("grant pg_read_all_data to web_reader");
      try {
        expect(() => migrateScratch(scratchAdminUrl)).toThrow(/member of another role/);
      } finally {
        await superSql.unsafe("revoke pg_read_all_data from web_reader");
      }
      migrateScratch(scratchAdminUrl);
      [row] =
        await superSql`select rolbypassrls, rolinherit from pg_roles where rolname = 'web_reader'`;
      expect([row?.rolbypassrls, row?.rolinherit]).toEqual([false, false]);
    });
  });

  describe("schema drift", () => {
    const pgType = (t: string) => t.replace(/^extensions\./, "");

    test("tables match the Drizzle schema", async () => {
      const cols = await superSql`select c.relname as t, a.attname as col,
          format_type(a.atttypid, a.atttypmod) as type, a.attnotnull as notnull,
          (a.atthasdef or a.attidentity <> '' or a.attgenerated <> '') as hasdef
        from pg_attribute a join pg_class c on c.oid = a.attrelid
        where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped`;
      const live = new Map(cols.map((c) => [`${c.t}.${c.col}`, c]));
      const declared = new Set<string>();
      for (const table of Object.values(tables)) {
        const config = getTableConfig(table);
        for (const column of config.columns) {
          const key = `${config.name}.${column.name}`;
          declared.add(key);
          const row = live.get(key);
          expect(row, `${key} is missing in the database`).toBeDefined();
          expect(pgType(row?.type), `${key} type`).toBe(column.getSQLType());
          expect(row?.notnull, `${key} not null`).toBe(column.notNull);
          expect(row?.hasdef, `${key} default`).toBe(
            column.hasDefault || column.generated !== undefined,
          );
        }
      }
      const extra = [...live.keys()].filter(
        (k) => !declared.has(k) && !k.startsWith("schema_migrations."),
      );
      expect(extra, "columns the Drizzle schema does not declare").toEqual([]);
    });

    test("every database table is declared", async () => {
      const rows =
        await superSql`select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'`;
      const declared = Object.values(tables).map((t) => getTableConfig(t).name);
      expect(
        rows
          .map((r) => r.relname)
          .filter((n) => n !== "schema_migrations")
          .sort(),
      ).toEqual([...declared].sort());
    });

    test("primary keys, indexes and unique constraints match", async () => {
      const pk =
        await superSql`select c.relname as t, array_agg(a.attname order by a.attname) as cols
        from pg_index i join pg_class c on c.oid = i.indrelid
        join pg_attribute a on a.attrelid = c.oid and a.attnum = any(i.indkey)
        where c.relnamespace = 'public'::regnamespace and i.indisprimary group by c.relname`;
      const livePk = new Map(pk.map((r) => [r.t, r.cols as string[]]));
      const idx =
        await superSql`select indexname from pg_indexes where schemaname = 'public' and indexname !~ '_pkey$'`;
      const liveIdx = new Set(idx.map((r) => r.indexname as string));
      liveIdx.delete("schema_migrations_pkey");
      const declaredIdx = new Set<string>();
      for (const table of Object.values(tables)) {
        const config = getTableConfig(table);
        const expected = [
          ...config.columns.filter((c) => c.primary).map((c) => c.name),
          ...config.primaryKeys.flatMap((p) => p.columns.map((c) => c.name)),
        ].sort();
        expect(livePk.get(config.name), `${config.name} primary key`).toEqual(expected);
        for (const i of config.indexes) declaredIdx.add(i.config.name ?? "");
        for (const u of config.uniqueConstraints) declaredIdx.add(u.name ?? "");
        for (const c of config.columns) if (c.isUnique) declaredIdx.add(c.uniqueName ?? "");
      }
      expect([...liveIdx].sort()).toEqual([...declaredIdx].sort());
    });

    test("views match the Drizzle schema", async () => {
      const cols =
        await superSql`select c.relname as t, a.attname as col, format_type(a.atttypid, a.atttypmod) as type
        from pg_attribute a join pg_class c on c.oid = a.attrelid
        where c.relnamespace = 'public'::regnamespace and c.relkind = 'v' and a.attnum > 0 and not a.attisdropped`;
      const live = new Map(cols.map((c) => [`${c.t}.${c.col}`, pgType(c.type)]));
      const declared = new Set<string>();
      for (const view of Object.values(views)) {
        const config = getViewConfig(view);
        for (const field of Object.values(config.selectedFields) as {
          name: string;
          getSQLType(): string;
        }[]) {
          const key = `${config.name}.${field.name}`;
          declared.add(key);
          expect(live.get(key), `${key} in the database`).toBe(field.getSQLType());
        }
      }
      expect([...live.keys()].sort()).toEqual([...declared].sort());
    });
  });
});
