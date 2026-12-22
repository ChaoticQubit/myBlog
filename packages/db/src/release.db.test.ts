import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import * as fc from "fast-check";
import postgres from "postgres";
import { migrate, realRun } from "../../../scripts/db.ts";

const adminUrl = process.env.DATABASE_URL_LOCAL ?? "";
const passwords = {
  web_reader: process.env.WEB_READER_PASSWORD ?? "",
  indexer: process.env.INDEXER_PASSWORD ?? "",
  owner_admin: process.env.OWNER_ADMIN_PASSWORD ?? "",
};
type Role = keyof typeof passwords;

async function reachable(): Promise<string> {
  if (adminUrl === "") return "DATABASE_URL_LOCAL is not set";
  if (Object.values(passwords).includes("")) return "a role password is not set";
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
  const message = `release.db.test.ts skipped: ${skipReason}. Start the stack and run bun run test:db.`;
  if (process.env.REQUIRE_DB === "1") throw new Error(message);
  console.warn(message);
}

const root = join(import.meta.dir, "../../..");
const scratch = `release_${randomBytes(6).toString("hex")}`;

function urlFor(database: string, role?: Role): string {
  const url = new URL(adminUrl);
  if (role !== undefined) {
    url.username = role;
    url.password = passwords[role];
  }
  url.pathname = `/${database}`;
  return url.toString();
}

const rawJsonb = { to: 3802, from: [3802], serialize: (v: string) => v, parse: JSON.parse };
const open = (url: string) =>
  postgres(url, { max: 1, onnotice: () => {}, types: { jsonb: rawJsonb } });
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const list = (items: (string | null)[]) =>
  `{${items.map((v) => (v === null ? "NULL" : `"${v}"`)).join(",")}}`;

const KINDS = [
  "article",
  "unfinished",
  "project",
  "shelf",
  "resume",
  "resume_pdf",
  "profile",
  "contact",
  "fact",
  "voice",
  "asset",
  "page",
  "site",
];
const NEW_TABLES = ["snapshots", "live_items", "releases", "release_items"];
const OWNER_FUNCTIONS = [
  "apply_release(bigint)",
  "cancel_release(bigint)",
  "snapshot_hash(text,text,jsonb,text[])",
  "snapshot_put(text,text,jsonb,text[])",
];
const TRIGGER_FUNCTIONS = ["blobs_guard()", "release_items_guard()", "snapshots_guard()"];
const STALE = "RL001";
const NOT_SCHEDULED = "RL002";
const IMMUTABLE = "RL003";
const BLOB_IN_USE = "RL004";
const BLOB_UNCHECKABLE = "RL005";

let maintenance: postgres.Sql;
let superSql: postgres.Sql;
let admin: postgres.Sql;
let other: postgres.Sql;
let web: postgres.Sql;
let indexer: postgres.Sql;

const outcome = (run: PromiseLike<unknown>): Promise<string> =>
  Promise.resolve(run).then(
    () => "ok",
    (error: { code?: string }) => error.code ?? String(error),
  );

async function failsWith(code: string, run: () => PromiseLike<unknown>): Promise<void> {
  expect(await outcome(run())).toBe(code);
}

let serial = 0;
const next = () => `item-${++serial}`;

type Item = { kind: string; id: string; before: string | null; after: string | null };

async function put(
  kind: string,
  id: string,
  data: string,
  blobs: (string | null)[] = [],
  sql: postgres.ISql = admin,
): Promise<string> {
  const [row] = await sql`select snapshot_put(${kind}, ${id}, ${data}::jsonb,
    ${list(blobs)}::text[]) as hash`;
  return row?.hash as string;
}

const page = (id: string, title: string, blobs: string[] = []) =>
  put("page", id, JSON.stringify({ title }), blobs);

async function addItems(sql: postgres.ISql, release: string, items: Item[]): Promise<void> {
  for (const i of items)
    await sql`insert into release_items (release_id, kind, item_id, before_hash, after_hash)
      values (${release}, ${i.kind}, ${i.id}, ${i.before}, ${i.after})`;
}

async function prepare(items: Item[], sql: postgres.ISql = admin): Promise<string> {
  const [row] = await sql`insert into releases default values returning id`;
  const release = row?.id as string;
  await addItems(sql, release, items);
  return release;
}

const apply = (release: string, sql: postgres.ISql = admin) =>
  sql`select apply_release(${release})`;
const cancel = (release: string) => admin`select cancel_release(${release})`;

async function publish(items: Item[]): Promise<string> {
  return (await admin.begin(async (tx) => {
    const release = await prepare(items, tx);
    await apply(release, tx);
    return release;
  })) as string;
}

const change = (id: string, before: string | null, after: string | null): Item => ({
  kind: "page",
  id,
  before,
  after,
});

const liveState = async () => [
  ...(await admin`select kind, item_id, hash, release_id from live_items order by kind, item_id`),
];
const visible = async (id: string) =>
  (await web`select data ->> 'title' as title from public_items where item_id = ${id}`).map(
    (r) => r.title,
  );
const stateOf = async (release: string) =>
  (await admin`select state, applied_at from releases where id = ${release}`)[0];
const blobVisible = async (hash: string) =>
  (await web`select 1 from public_blobs where hash = ${hash}`).length === 1;

async function addBlob(text: string): Promise<string> {
  const bytes = Buffer.from(text);
  const hash = sha256(bytes);
  await admin`insert into blobs (hash, mime, bytes) values (${hash}, 'image/png', ${bytes})`;
  return hash;
}

async function lockWaiters(count: number): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const [row] = await superSql`select count(*)::int as n from pg_stat_activity
      where datname = current_database() and wait_event_type = 'Lock'`;
    if (row?.n === count) return;
    await Bun.sleep(25);
  }
  throw new Error(`never saw ${count} sessions waiting on a lock`);
}

describe.skipIf(skipReason !== "")("releases against the live database", () => {
  beforeAll(async () => {
    maintenance = open(adminUrl);
    await maintenance.unsafe(`create database ${scratch}`);
    migrate(
      {
        run: realRun,
        env: {
          DATABASE_URL_LOCAL: urlFor(scratch),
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
    superSql = open(urlFor(scratch));
    admin = open(urlFor(scratch, "owner_admin"));
    other = open(urlFor(scratch, "owner_admin"));
    web = open(urlFor(scratch, "web_reader"));
    indexer = open(urlFor(scratch, "indexer"));
  }, 120_000);

  afterAll(async () => {
    for (const sql of [admin, other, web, indexer, superSql]) await sql?.end({ timeout: 5 });
    await maintenance?.unsafe(`drop database if exists ${scratch} with (force)`);
    await maintenance?.end({ timeout: 5 });
  });

  describe("snapshots", () => {
    test("key order and spacing do not change the hash, and a second put adds no row", async () => {
      const id = next();
      const first = await put("page", id, '{"a":1,"b":{"c":[1,2],"d":null}}');
      const second = await put("page", id, '{ "b" : { "d": null, "c": [1, 2] },\n "a": 1 }');
      expect(second).toBe(first);
      expect(first).toMatch(/^[0-9a-f]{64}$/);
      const [count] = await admin`select count(*)::int as n from snapshots where item_id = ${id}`;
      expect(count?.n).toBe(1);
      const [direct] = await admin`select snapshot_hash('page', ${id},
        '{"b":{"c":[1,2],"d":null},"a":1}'::jsonb, '{}') as hash`;
      expect(direct?.hash).toBe(first);
    });

    test("equal data under another item, kind, content or blob list hashes differently", async () => {
      const id = next();
      const blob = await addBlob("hash-blob");
      const hashes = [
        await put("page", id, '{"a":1}'),
        await put("page", `${id}-b`, '{"a":1}'),
        await put("site", id, '{"a":1}'),
        await put("page", id, '{"a":2}'),
        await put("page", id, '{"a":1}', [blob]),
      ];
      expect(new Set(hashes).size).toBe(hashes.length);
    });

    test("blob order and repeats do not change the hash", async () => {
      const id = next();
      const a = await addBlob("order-a");
      const b = await addBlob("order-b");
      expect(await put("page", id, "{}", [b, a, b])).toBe(await put("page", id, "{}", [a, b]));
      const [row] = await admin`select blobs from snapshots where item_id = ${id}`;
      expect(row?.blobs).toEqual([a, b].sort());
    });

    test("an unknown or null blob is refused and stores nothing", async () => {
      const id = next();
      const known = await addBlob("known");
      await failsWith("23503", () => put("page", id, "{}", [known, "0".repeat(64)]));
      await failsWith("23503", () => put("page", id, "{}", [null]));
      expect((await admin`select 1 from snapshots where item_id = ${id}`).length).toBe(0);
    });

    test("every listed kind is accepted, and bad input is refused", async () => {
      for (const kind of KINDS) await put(kind, "every-kind", "{}");
      await failsWith("23514", () => put("secret", next(), "{}"));
      await failsWith("23514", () => put("page", " ", "{}"));
      await failsWith("23514", () => put("page", "i".repeat(201), "{}"));
      await failsWith("23514", () =>
        put("page", next(), JSON.stringify({ x: "x".repeat(4_194_304) })),
      );
      await failsWith("23502", () => admin`select snapshot_put('page', 'no-data', null, '{}')`);
    });

    test("not even the migration role can change, delete or misname a row", async () => {
      const id = next();
      await put("page", id, "{}");
      await failsWith(
        IMMUTABLE,
        () => superSql`update snapshots set data = '{"x":1}' where item_id = ${id}`,
      );
      await failsWith(IMMUTABLE, () => superSql`delete from snapshots where item_id = ${id}`);
      await failsWith(IMMUTABLE, () => superSql.unsafe("truncate snapshots cascade"));
      await failsWith(
        "23514",
        () => superSql`insert into snapshots (hash, kind, item_id, data)
          values (${"0".repeat(64)}, 'page', 'forged', '{}')`,
      );
    });
  });

  describe("releases", () => {
    test("a new item goes live and the release is recorded", async () => {
      const id = next();
      const v1 = await page(id, "one");
      expect(await visible(id)).toEqual([]);
      const release = await publish([change(id, null, v1)]);
      expect(await visible(id)).toEqual(["one"]);
      const row = await stateOf(release);
      expect(row?.state).toBe("applied");
      expect(row?.applied_at).toBeInstanceOf(Date);
      const [live] = await admin`select hash, release_id from live_items where item_id = ${id}`;
      expect([live?.hash, live?.release_id]).toEqual([v1, release]);
    });

    test("an edit replaces, a removal hides, and a rollback points back at an old hash", async () => {
      const id = next();
      const v1 = await page(id, "one");
      const v2 = await page(id, "two");
      await publish([change(id, null, v1)]);
      await publish([change(id, v1, v2)]);
      expect(await visible(id)).toEqual(["two"]);
      await publish([change(id, v2, v1)]);
      expect(await visible(id)).toEqual(["one"]);
      await publish([change(id, v1, null)]);
      expect(await visible(id)).toEqual([]);
      const [history] =
        await admin`select count(*)::int as n from release_items where item_id = ${id}`;
      expect(history?.n).toBe(4);
    });

    test("a stale before hash is refused and nothing changes", async () => {
      const id = next();
      const [v1, v2, v3] = [await page(id, "1"), await page(id, "2"), await page(id, "3")];
      await publish([change(id, null, v1)]);
      await publish([change(id, v1, v2)]);
      for (const item of [change(id, v1, v3), change(id, null, v3), change(id, v3, null)]) {
        const release = await prepare([item]);
        const before = await liveState();
        await failsWith(STALE, () => apply(release));
        expect(await liveState()).toEqual(before);
        expect((await stateOf(release))?.state).toBe("scheduled");
      }
    });

    test("a release across several items is all or nothing", async () => {
      const ids = [next(), next(), next()] as const;
      const old = await page(ids[2], "old");
      const current = await page(ids[2], "current");
      await publish([change(ids[2], null, current)]);
      const [a, b] = [await page(ids[0], "a"), await page(ids[1], "b")];
      const release = await prepare([
        change(ids[0], null, a),
        change(ids[1], null, b),
        change(ids[2], old, null),
      ]);
      const before = await liveState();
      await failsWith(STALE, () => apply(release));
      expect(await liveState()).toEqual(before);
      await publish([
        change(ids[0], null, a),
        change(ids[1], null, b),
        change(ids[2], current, null),
      ]);
      expect([await visible(ids[0]), await visible(ids[1]), await visible(ids[2])]).toEqual([
        ["a"],
        ["b"],
        [],
      ]);
    });

    test("an immediate release that is refused leaves no row behind", async () => {
      const id = next();
      const v1 = await page(id, "one");
      const count = async () => (await admin`select count(*)::int as n from releases`)[0]?.n;
      const before = await count();
      await failsWith(STALE, () => publish([change(id, v1, null)]));
      expect(await count()).toBe(before);
    });

    test("only a scheduled release is applied or cancelled", async () => {
      const id = next();
      const v1 = await page(id, "one");
      const applied = await publish([change(id, null, v1)]);
      await failsWith(NOT_SCHEDULED, () => apply(applied));
      await failsWith(NOT_SCHEDULED, () => cancel(applied));
      const cancelled = await prepare([change(id, v1, null)]);
      await cancel(cancelled);
      expect((await stateOf(cancelled))?.state).toBe("cancelled");
      await failsWith(NOT_SCHEDULED, () => apply(cancelled));
      await failsWith(NOT_SCHEDULED, () => cancel(cancelled));
      await failsWith(NOT_SCHEDULED, () => apply("999999"));
      await failsWith(NOT_SCHEDULED, () => cancel("999999"));
      expect(await visible(id)).toEqual(["one"]);
    });

    test("an item must change and must name its own snapshots", async () => {
      const id = next();
      const mine = await page(id, "mine");
      const theirs = await page(next(), "theirs");
      const site = await put("site", id, "{}");
      const bad = (item: Item) => () => prepare([item]);
      await failsWith("23514", bad(change(id, mine, mine)));
      await failsWith("23514", bad(change(id, null, null)));
      await failsWith("23503", bad(change(id, null, theirs)));
      await failsWith("23503", bad(change(id, theirs, mine)));
      await failsWith("23503", bad(change(id, null, site)));
      await failsWith("23503", bad(change(id, null, "0".repeat(64))));
      await failsWith("23505", () => prepare([change(id, null, mine), change(id, null, mine)]));
    });

    test("the owner cannot forge or extend history", async () => {
      const id = next();
      const v1 = await page(id, "one");
      await failsWith(
        "42501",
        () => admin`insert into releases (state, applied_at) values ('applied', now())`,
      );
      await failsWith("42501", () => admin`insert into releases (state) values ('cancelled')`);
      await failsWith("42501", () => admin`insert into releases (failure) values ('x')`);
      const applied = await publish([change(id, null, v1)]);
      await failsWith(NOT_SCHEDULED, () => addItems(admin, applied, [change(next(), v1, null)]));
      const cancelled = await prepare([]);
      await cancel(cancelled);
      await failsWith(NOT_SCHEDULED, () => addItems(admin, cancelled, [change(id, v1, null)]));
    });

    test("two releases on the same item race: exactly one wins", async () => {
      const id = next();
      const [v1, v2, v3] = [await page(id, "1"), await page(id, "2"), await page(id, "3")];
      await publish([change(id, null, v1)]);
      const a = await prepare([change(id, v1, v2)]);
      const b = await prepare([change(id, v1, v3)]);
      const gate = open(urlFor(scratch));
      let race: Promise<string>[] = [];
      try {
        await gate`select pg_advisory_lock(hashtextextended('public.apply_release', 0))`;
        race = [outcome(apply(a)), outcome(apply(b, other))];
        await lockWaiters(2);
      } finally {
        await gate.end({ timeout: 5 });
      }
      const results = await Promise.all(race);
      expect([...results].sort()).toEqual([STALE, "ok"].sort());
      expect(await visible(id)).toEqual([results[0] === "ok" ? "2" : "3"]);
    });

    test("releases are numbered in the order they went live, not the order they began", async () => {
      const [first, second] = [next(), next()];
      const slow = await prepare([change(first, null, await page(first, "1"))]);
      const fast = await prepare([change(second, null, await page(second, "2"))]);
      await admin.begin(async (tx) => {
        await tx`select now()`;
        await apply(fast, other);
        await apply(slow, tx);
      });
      const order = await admin`select id from releases where id in (${slow}, ${fast})
        order by applied_order`;
      expect(order.map((row) => row.id)).toEqual([fast, slow]);
      expect([...(await web`select * from public_release`)]).toEqual([{ id: slow }]);
      const waiting = await prepare([]);
      expect([...(await web`select * from public_release`)]).toEqual([{ id: slow }]);
      const [row] = await admin`select applied_order from releases where id = ${waiting}`;
      expect(row?.applied_order).toBeNull();
    });

    test("an item cannot slip into a release while it is being applied", async () => {
      const id = next();
      const v1 = await page(id, "one");
      const release = await prepare([change(id, null, v1)]);
      const late = next();
      const lateHash = await page(late, "late");
      let insert: Promise<string> | undefined;
      await admin.begin(async (tx) => {
        await apply(release, tx);
        insert = outcome(addItems(other, release, [change(late, null, lateHash)]));
        await lockWaiters(1);
      });
      expect(await insert).toBe(NOT_SCHEDULED);
      expect((await admin`select 1 from release_items where item_id = ${late}`).length).toBe(0);
    });

    test("apply asserts that the live state matches the release", async () => {
      const id = next();
      const v1 = await page(id, "one");
      const release = await prepare([change(id, null, v1)]);
      await superSql.unsafe(`create function public.swallow() returns trigger language plpgsql
        as 'begin return null; end';
        create trigger swallow before insert on public.live_items
        for each row execute function public.swallow()`);
      try {
        await failsWith("P0004", () => apply(release));
      } finally {
        await superSql.unsafe(
          "drop trigger swallow on public.live_items; drop function public.swallow()",
        );
      }
      expect((await stateOf(release))?.state).toBe("scheduled");
    });
  });

  describe("blobs", () => {
    test("a blob is public only while a live snapshot lists it", async () => {
      const id = next();
      const blob = await addBlob("private-until-released");
      const withBlob = await page(id, "with", [blob]);
      const without = await page(id, "without");
      expect(await blobVisible(blob)).toBe(false);
      await publish([change(id, null, withBlob)]);
      const [row] = await web`select mime, bytes from public_blobs where hash = ${blob}`;
      expect([row?.mime, row?.bytes.toString()]).toEqual(["image/png", "private-until-released"]);
      await publish([change(id, withBlob, without)]);
      expect(await blobVisible(blob)).toBe(false);
      await publish([change(id, without, withBlob)]);
      expect(await blobVisible(blob)).toBe(true);
      await publish([change(id, withBlob, null)]);
      expect(await blobVisible(blob)).toBe(false);
    });

    test("a blob any snapshot lists cannot be deleted or renamed", async () => {
      const blob = await addBlob("kept");
      await page(next(), "keeps", [blob]);
      await failsWith(BLOB_IN_USE, () => admin`delete from blobs where hash = ${blob}`);
      const bytes = Buffer.from("renamed");
      await failsWith(
        BLOB_IN_USE,
        () =>
          admin`update blobs set hash = ${sha256(bytes)}, bytes = ${bytes} where hash = ${blob}`,
      );
      const loose = await addBlob("loose");
      expect((await admin`delete from blobs where hash = ${loose} returning 1`).length).toBe(1);
    });

    test("a delete that races a snapshot waits for it and is refused", async () => {
      const blob = await addBlob("raced");
      const id = next();
      let removal: Promise<string> | undefined;
      await admin.begin(async (tx) => {
        await put("page", id, "{}", [blob], tx);
        removal = outcome(other`delete from blobs where hash = ${blob}`);
        await lockWaiters(1);
      });
      expect(await removal).toBe(BLOB_IN_USE);
    });

    test("a stricter isolation level cannot see new snapshots, so it cannot delete a blob", async () => {
      for (const level of ["repeatable read", "serializable"]) {
        const blob = await addBlob(`isolated ${level}`);
        let removal = "";
        await other.unsafe(`begin isolation level ${level}`);
        try {
          await other`select 1 from blobs limit 1`;
          await page(next(), "listed", [blob]);
          removal = await outcome(other`delete from blobs where hash = ${blob}`);
        } finally {
          await other`rollback`;
        }
        expect([level, removal]).toEqual([level, BLOB_UNCHECKABLE]);
        expect((await admin`select 1 from blobs where hash = ${blob}`).length).toBe(1);
      }
    });
  });

  describe("access", () => {
    test("row level security is enabled and forced on every new table", async () => {
      const rows = await superSql`select relname from pg_class
        where relnamespace = 'public'::regnamespace and relname in ${superSql(NEW_TABLES)}
          and relrowsecurity and relforcerowsecurity`;
      expect(rows.map((r) => r.relname).sort()).toEqual([...NEW_TABLES].sort());
    });

    test("no role writes live_items or snapshots, and the owner cannot edit history", async () => {
      const writes = (table: string, column: string) => [
        `insert into public.${table} default values`,
        `update public.${table} set ${column} = ${column}`,
        `delete from public.${table}`,
        `truncate public.${table} cascade`,
      ];
      const closed = [...writes("live_items", "hash"), ...writes("snapshots", "data")];
      for (const sql of [web, indexer, admin])
        for (const statement of closed) await failsWith("42501", () => sql.unsafe(statement));
      for (const statement of [
        ...writes("releases", "state").slice(1),
        ...writes("release_items", "after_hash").slice(1),
      ])
        await failsWith("42501", () => admin.unsafe(statement));
      for (const view of ["public.public_items", "public.public_blobs", "public.public_release"])
        for (const role of ["web_reader", "owner_admin"]) {
          const [row] = await superSql`select has_any_column_privilege(${role}, ${view},
            'INSERT, UPDATE') or has_table_privilege(${role}, ${view}, 'DELETE, TRUNCATE') as any`;
          expect([view, role, row?.any]).toEqual([view, role, false]);
        }
    });

    test("the owner reads everything, web_reader only the three views, indexer nothing", async () => {
      for (const name of [...NEW_TABLES, "public_items", "public_blobs", "public_release"])
        await admin.unsafe(`select * from public.${name} limit 1`);
      await web`select * from public_items limit 1`;
      await web`select * from public_blobs limit 1`;
      await web`select * from public_release limit 1`;
      for (const name of NEW_TABLES)
        await failsWith("42501", () => web.unsafe(`select * from public.${name}`));
      for (const name of [...NEW_TABLES, "public_items", "public_blobs", "public_release"])
        await failsWith("42501", () => indexer.unsafe(`select * from public.${name}`));
      const views = await superSql`select relname, reloptions from pg_class
        where relname in ('public_items', 'public_blobs', 'public_release') order by relname`;
      expect(views).toHaveLength(3);
      for (const view of views) expect(view.reloptions).toContain("security_barrier=true");
    });

    test("only the owner executes the new functions, and no stock role does", async () => {
      for (const signature of [...OWNER_FUNCTIONS, ...TRIGGER_FUNCTIONS]) {
        const fn = `public.${signature}`;
        const [row] = await superSql`select
          has_function_privilege('web_reader', ${fn}, 'execute') as web,
          has_function_privilege('indexer', ${fn}, 'execute') as indexer,
          has_function_privilege('anon', ${fn}, 'execute') as anon,
          has_function_privilege('authenticated', ${fn}, 'execute') as authenticated,
          has_function_privilege('service_role', ${fn}, 'execute') as service,
          has_function_privilege('owner_admin', ${fn}, 'execute') as owner`;
        expect([signature, { ...row }]).toEqual([
          signature,
          {
            web: false,
            indexer: false,
            anon: false,
            authenticated: false,
            service: false,
            owner: OWNER_FUNCTIONS.includes(signature),
          },
        ]);
      }
      for (const sql of [web, indexer])
        for (const call of [
          "select public.apply_release(1)",
          "select public.cancel_release(1)",
          "select public.snapshot_hash('page', 'a', '{}', '{}')",
          "select public.snapshot_put('page', 'a', '{}', '{}')",
        ])
          await failsWith("42501", () => sql.unsafe(call));
    });

    test("the definer functions pin their search path", async () => {
      const rows = await superSql`select proname, proconfig from pg_proc
        where pronamespace = 'public'::regnamespace and prosecdef
          and proname in ('apply_release', 'cancel_release', 'snapshot_put',
            'blobs_guard', 'release_items_guard')`;
      expect(rows.length).toBe(5);
      for (const row of rows)
        expect(row.proconfig).toEqual(["search_path=pg_catalog, public, pg_temp"]);
    });
  });

  describe("any history", () => {
    const ITEMS = 3;
    const VERSIONS = 3;
    const item = fc.nat({ max: ITEMS - 1 });
    const version = fc.nat({ max: VERSIONS - 1 });
    const step = fc.oneof(
      fc.record({
        type: fc.constant("release" as const),
        changes: fc.uniqueArray(fc.record({ item, version: fc.option(version) }), {
          minLength: 1,
          maxLength: ITEMS,
          selector: (c) => c.item,
        }),
      }),
      fc.record({ type: fc.constant("rollback" as const), to: fc.nat() }),
      fc.record({ type: fc.constant("stale" as const), item, version }),
    );

    test("live_items equals a plain in-memory model", async () => {
      let run = 0;
      await fc.assert(
        fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 10 }), async (steps) => {
          const prefix = `model-${++run}-`;
          const ids = Array.from({ length: ITEMS }, (_, i) => `${prefix}${i}`);
          const hashes: string[][] = [];
          for (const id of ids) {
            const versions: string[] = [];
            for (let v = 0; v < VERSIONS; v++) versions.push(await page(id, `v${v}`));
            hashes.push(versions);
          }
          const model = new Map<string, string>();
          const history = [new Map(model)];
          const changesTo = (target: (string | null)[]) =>
            ids.flatMap((id, i) => {
              const before = model.get(id) ?? null;
              const after = target[i] ?? null;
              return before === after ? [] : [change(id, before, after)];
            });
          for (const s of steps) {
            if (s.type === "stale") {
              const id = ids[s.item] as string;
              const hash = hashes[s.item]?.[s.version] as string;
              const current = model.get(id) ?? null;
              const wrong = current === hash ? null : hash;
              const after = hashes[s.item]?.find((h) => h !== wrong && h !== current) as string;
              await failsWith(STALE, () => publish([change(id, wrong, after)]));
            } else {
              const target = ids.map((id) => model.get(id) ?? null);
              if (s.type === "rollback") {
                const old = history[s.to % history.length] as Map<string, string>;
                ids.forEach((id, i) => {
                  target[i] = old.get(id) ?? null;
                });
              } else {
                for (const c of s.changes)
                  target[c.item] =
                    c.version === null ? null : (hashes[c.item]?.[c.version] ?? null);
              }
              const items = changesTo(target);
              if (items.length === 0) continue;
              await publish(items);
              for (const i of items) {
                if (i.after === null) model.delete(i.id);
                else model.set(i.id, i.after);
              }
              history.push(new Map(model));
            }
            const rows = await admin`select item_id, hash from live_items
              where item_id like ${`${prefix}%`}`;
            expect(new Map(rows.map((r) => [r.item_id, r.hash]))).toEqual(model);
          }
        }),
        { numRuns: 25 },
      );
    }, 120_000);
  });
});
