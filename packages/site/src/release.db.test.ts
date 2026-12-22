import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Connection, closeAll, connect } from "@myblog/db/client";
import * as fc from "fast-check";
import postgres from "postgres";
import { migrate, realRun } from "../../../scripts/db.ts";
import { type Change, diff, itemKey, type Live } from "./diff";
import { DEFAULT_FEATURES } from "./features";
import type { Snapshot } from "./kinds";
import { readLive, UnreadableItem } from "./live";
import { listReleases, type Released, release, rollback } from "./release";
import { DEFAULT_SITE_DESIGN, DEFAULT_SITE_IDENTITY, SITE_KEYS } from "./settings";
import { loadSite, writeSiteData } from "./site-data";
import { readWorking } from "./working";

const adminUrl = process.env.DATABASE_URL_LOCAL ?? "";
const passwords = {
  web_reader: process.env.WEB_READER_PASSWORD ?? "",
  indexer: process.env.INDEXER_PASSWORD ?? "",
  owner_admin: process.env.OWNER_ADMIN_PASSWORD ?? "",
};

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
  const message = `site release.db.test.ts skipped: ${skipReason}. Start the stack and run bun run test:db.`;
  if (process.env.REQUIRE_DB === "1") throw new Error(message);
  console.warn(message);
}

const database = `publish_${randomBytes(6).toString("hex")}`;

function urlFor(role?: "owner_admin" | "web_reader"): string {
  const url = new URL(adminUrl);
  if (role !== undefined) {
    url.username = role;
    url.password = passwords[role];
  }
  url.pathname = `/${database}`;
  return url.toString();
}

let maintenance: postgres.Sql;
let superSql: postgres.Sql;
let owner: Connection;
let web: Connection;
let folder: string;

const body = { version: 1, blocks: [] } as const;
const site: Snapshot = {
  kind: "site",
  id: "site",
  data: { ...DEFAULT_SITE_IDENTITY, ...DEFAULT_SITE_DESIGN, features: DEFAULT_FEATURES },
};
const profile: Snapshot = {
  kind: "profile",
  id: "profile",
  data: { name: "Public person", handles: [], body },
};
const base = [site, profile];
const shelf = (id: string, title: string): Snapshot => ({
  kind: "shelf",
  id,
  data: { kind: "book", title, order: 0 },
});
const project = (id: string, slug: string): Snapshot => ({
  kind: "project",
  id,
  data: {
    slug,
    title: slug,
    status: "active",
    order: 0,
    featured: false,
    topics: [],
    links: [],
  },
});
const pointing = (id: string, slug: string): Snapshot => ({
  kind: "unfinished",
  id,
  data: {
    slug: id,
    title: id,
    question: "Why?",
    status: "paused",
    lastTouched: "2026-01-01",
    evidence: [],
    project: slug,
    body,
  },
});

const changesTo = async (working: Snapshot[]): Promise<Change[]> =>
  diff(working, await readLive(owner));

function idOf(result: Released): string {
  if (!result.ok) throw new Error(`refused: ${JSON.stringify(result)}`);
  return result.id;
}

const publish = async (working: Snapshot[]) =>
  idOf(await release(owner, await changesTo(working), null));

async function back(to: string): Promise<string> {
  const result = await rollback(owner, to);
  if (!result.ok) throw new Error(`refused: ${JSON.stringify(result)}`);
  return result.id;
}

const shown = (items: readonly Snapshot[]) =>
  Object.fromEntries(items.map((item) => [itemKey(item), item.data]));
const liveNow = async () => shown(await readLive(web));

const counts = async () => {
  const [row] = await superSql`select
    (select count(*)::int from releases) as releases,
    (select count(*)::int from release_items) as items,
    (select count(*)::int from live_items) as live`;
  return { ...row };
};

const clear = () => superSql`truncate releases, release_items, live_items restart identity`;

async function waiting(sessions: number): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const [row] = await superSql`select count(*)::int as n from pg_stat_activity
      where datname = current_database() and wait_event_type = 'Lock'`;
    if (row?.n === sessions) return;
    await Bun.sleep(25);
  }
  throw new Error(`never saw ${sessions} sessions waiting on a lock`);
}

async function whileLocked<T>(start: () => Promise<T>[]): Promise<T[]> {
  const holder = await superSql.reserve();
  let running: Promise<T>[] = [];
  try {
    await holder`begin`;
    await holder`select pg_advisory_xact_lock(hashtextextended('public.apply_release', 0))`;
    running = start();
    await waiting(running.length);
  } finally {
    await holder`commit`;
    holder.release();
  }
  return Promise.all(running);
}

const foundBy = async (query: string) =>
  (
    await web.sql`select distinct title from search_live_passages(${query})
      where method = 'fulltext' order by title`
  ).map((row) => row.title);

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

async function uploadPdf(sanitized: boolean): Promise<string> {
  const content = Buffer.from(`%PDF-1.7 ${randomBytes(8).toString("hex")}`);
  await owner.sql`insert into resume_pdfs (filename, content, pages, sanitized, approved_at)
    values ('resume.pdf', ${content}, 1, ${sanitized}, now())`;
  return sha256(content);
}

const pdf = (blob: string): Snapshot => ({ kind: "resume_pdf", id: "resume_pdf", data: { blob } });
const visibleBlobs = async (hash: string) =>
  [...(await web.sql`select mime from public_blobs where hash = ${hash}`)].map((row) => row.mime);

describe.skipIf(skipReason !== "")("publishing against the live database", () => {
  beforeAll(async () => {
    maintenance = postgres(adminUrl, { max: 1, onnotice: () => {} });
    await maintenance.unsafe(`create database ${database}`);
    migrate(
      {
        run: realRun,
        env: {
          DATABASE_URL_LOCAL: urlFor(),
          WEB_READER_PASSWORD: passwords.web_reader,
          INDEXER_PASSWORD: passwords.indexer,
          OWNER_ADMIN_PASSWORD: passwords.owner_admin,
        },
        dotenv: () => ({}),
        now: () => new Date(),
        root: join(import.meta.dir, "../../.."),
        log: () => {},
      },
      "local",
      join(import.meta.dir, "../../db/migrations"),
    );
    superSql = postgres(urlFor(), { max: 3, onnotice: () => {} });
    owner = connect("owner_admin", { DATABASE_URL_OWNER_ADMIN: urlFor("owner_admin") });
    web = connect("web_reader", { DATABASE_URL_WEB_READER: urlFor("web_reader") });
    folder = mkdtempSync(join(tmpdir(), "site-publish-"));
  }, 120_000);

  afterAll(async () => {
    await closeAll();
    await superSql?.end({ timeout: 5 });
    await maintenance?.unsafe(`drop database if exists ${database} with (force)`);
    await maintenance?.end({ timeout: 5 });
    if (folder !== undefined) rmSync(folder, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await clear();
  });

  describe("release", () => {
    test("search answers from a release, and from an earlier one gone back to, at once", async () => {
      await clear();
      const first = await publish([...base, shelf("s", "Lighthouse")]);
      expect(await foundBy("lighthouse")).toEqual(["Lighthouse"]);
      await publish([...base, shelf("s", "Windmill")]);
      expect([await foundBy("lighthouse"), await foundBy("windmill")]).toEqual([[], ["Windmill"]]);
      await superSql`delete from snapshot_passages`;
      await back(first);
      expect([await foundBy("lighthouse"), await foundBy("windmill")]).toEqual([
        ["Lighthouse"],
        [],
      ]);
    });

    test("publishes only the changes picked", async () => {
      await publish([...base, shelf("a", "A"), shelf("b", "B")]);
      const working = [...base, shelf("a", "A2"), shelf("c", "C")];
      const picked = (await changesTo(working)).filter((change) => change.id !== "c");
      idOf(await release(owner, picked, null));
      expect(await liveNow()).toEqual(shown([...base, shelf("a", "A2")]));
    });

    test("refuses the whole pick when one item fails, and changes nothing", async () => {
      await publish([...base, shelf("a", "A")]);
      const before = [await counts(), await liveNow()];
      const working = [...base, shelf("a", "A2"), pointing("u", "nowhere")];
      const result = await release(owner, await changesTo(working), null);
      expect(result).toMatchObject({
        ok: false,
        reason: "invalid",
        problems: [{ kind: "unfinished", id: "u", path: "project" }],
      });
      expect([await counts(), await liveNow()]).toEqual(before);
    });

    test("parses every picked item again", async () => {
      await publish(base);
      const result = await release(owner, await changesTo([...base, shelf("a", "")]), null);
      expect(result).toMatchObject({
        ok: false,
        reason: "invalid",
        problems: [{ kind: "shelf", id: "a", path: "title" }],
      });
      expect(await liveNow()).toEqual(shown(base));
    });

    test("needs the site and the profile", async () => {
      const result = await release(owner, await changesTo([shelf("a", "A")]), null);
      expect(result).toMatchObject({ ok: false, reason: "invalid" });
      expect(await counts()).toEqual({ releases: 0, items: 0, live: 0 });
    });

    test("refuses an empty pick, and a pick that is already live", async () => {
      expect(await release(owner, [], null)).toEqual({ ok: false, reason: "empty" });
      await publish(base);
      const current = (await readLive(owner)).find((item) => item.kind === "profile") as Live;
      const same: Change = {
        kind: "profile",
        id: "profile",
        title: "Profile",
        change: "edited",
        before: current,
        after: profile,
      };
      expect(await release(owner, [same], null)).toEqual({ ok: false, reason: "empty" });
      expect((await counts()).releases).toBe(1);
    });

    test("says what changed since the owner looked, and writes nothing", async () => {
      await publish([...base, shelf("a", "A")]);
      const picked = await changesTo([...base, shelf("a", "Mine"), shelf("b", "B")]);
      await publish([...base, shelf("a", "Theirs")]);
      const before = await counts();
      const stale = {
        ok: false as const,
        reason: "stale" as const,
        items: [{ kind: "shelf" as const, id: "a", title: "Mine" }],
      };
      expect(await release(owner, picked, null)).toEqual(stale);
      expect(await release(owner, picked, new Date("2999-01-01"))).toEqual(stale);
      expect(await counts()).toEqual(before);
    });

    test("lets one of two edits of the same item through when they run together", async () => {
      await publish([...base, shelf("a", "A")]);
      const one = await changesTo([...base, shelf("a", "One")]);
      const two = await changesTo([...base, shelf("a", "Two")]);
      const results = await whileLocked(() => [
        release(owner, one, null),
        release(owner, two, null),
      ]);
      expect(results.map((result) => (result.ok ? "ok" : result.reason)).sort()).toEqual([
        "ok",
        "stale",
      ]);
    });

    test("judges two releases that run together one after the other", async () => {
      await publish([...base, project("p", "tool")]);
      const removal = await changesTo(base);
      const link = await changesTo([...base, project("p", "tool"), pointing("u", "tool")]);
      const results = await whileLocked(() => [
        release(owner, removal, null),
        release(owner, link, null),
      ]);
      expect(results.map((result) => (result.ok ? "ok" : result.reason)).sort()).toEqual([
        "invalid",
        "ok",
      ]);
    });

    test("waits for a scheduled release that is being applied, then judges against it", async () => {
      await publish([...base, project("p", "tool")]);
      const at = new Date("2999-01-01");
      const removal = idOf(await release(owner, await changesTo(base), at));
      const link = await changesTo([...base, project("p", "tool"), pointing("u", "tool")]);
      let linking: Promise<Released> | undefined;
      await superSql.begin(async (sql) => {
        await sql`select apply_release(${removal})`;
        linking = release(owner, link, null);
        await waiting(1);
      });
      expect(await linking).toMatchObject({ ok: false, reason: "invalid" });
    });

    test("stores what the parser returns, not what the pick carried", async () => {
      const features = { ...DEFAULT_FEATURES, private: "do not publish" };
      const sent = { ...site, data: { ...site.data, features } } as Snapshot;
      idOf(await release(owner, await changesTo([sent, profile]), null));
      expect(await liveNow()).toEqual(shown(base));
      const [stored] = await superSql`select count(*)::int as n from public_items
        where data -> 'features' ? 'private'`;
      expect(stored?.n).toBe(0);
    });

    test("keeps a scheduled release out of sight", async () => {
      await publish(base);
      const at = new Date("2999-01-01T10:00:00.000Z");
      const result = await release(owner, await changesTo([...base, shelf("a", "A")]), at);
      expect(result).toMatchObject({ ok: true, state: "scheduled" });
      expect(await liveNow()).toEqual(shown(base));
      const [newest] = await listReleases(owner, 1);
      expect(newest).toMatchObject({
        id: idOf(result),
        state: "scheduled",
        runAt: at.toISOString(),
        appliedAt: null,
      });
    });

    test("fails loudly, naming the item, when a live row does not parse", async () => {
      await publish(base);
      await superSql.begin(async (sql) => {
        const [put] = await sql`select snapshot_put('shelf', 'broken',
          '{"title":"Half a book"}'::jsonb) as hash`;
        const [row] = await sql`insert into releases default values returning id`;
        await sql`insert into release_items values (${row?.id}, 'shelf', 'broken', null,
          ${put?.hash})`;
        await sql`select apply_release(${row?.id})`;
      });
      await expect(readLive(web)).rejects.toThrow(UnreadableItem);
      await expect(readLive(web)).rejects.toThrow('shelf "Half a book" (broken)');
      await expect(writeSiteData(web, join(folder, "broken.json"))).rejects.toThrow(UnreadableItem);
    });

    test("is not open to web_reader, which can still read what is live", async () => {
      await publish(base);
      const picked = await changesTo([...base, shelf("a", "A")]);
      await expect(release(web, picked, null)).rejects.toMatchObject({ code: "42501" });
      await expect(rollback(web, "1")).rejects.toMatchObject({ code: "42501" });
      expect(await liveNow()).toEqual(shown(base));
    });

    test("shows the PDF's bytes only once the release is applied", async () => {
      await publish(base);
      const blob = await uploadPdf(true);
      const picked = await changesTo([...base, pdf(blob)]);
      expect(await visibleBlobs(blob)).toEqual([]);
      idOf(await release(owner, picked, null));
      expect(await visibleBlobs(blob)).toEqual(["application/pdf"]);
    });

    test("refuses a PDF that is gone or never passed the upload check", async () => {
      await publish(base);
      for (const blob of [await uploadPdf(false), "f".repeat(64)]) {
        const result = await release(owner, await changesTo([...base, pdf(blob)]), null);
        expect(result).toMatchObject({
          ok: false,
          reason: "invalid",
          problems: [{ kind: "resume_pdf", path: "blob" }],
        });
        const [stored] = await superSql`select count(*)::int as n from blobs where hash = ${blob}`;
        expect(stored?.n).toBe(0);
      }
    });

    test("leaves nothing to publish after the working copy goes out whole", async () => {
      const settings = [
        [SITE_KEYS.identity, DEFAULT_SITE_IDENTITY],
        [SITE_KEYS.design, DEFAULT_SITE_DESIGN],
        [SITE_KEYS.features, DEFAULT_FEATURES],
      ] as const;
      for (const [key, value] of settings) {
        await superSql`insert into settings (key, value, public)
          values (${key}, ${JSON.stringify(value)}::text::jsonb, true) on conflict (key) do nothing`;
      }
      await superSql`insert into profile (name) values ('Public person') on conflict do nothing`;
      const working = await readWorking(owner);
      expect(working.problems).toEqual([]);
      idOf(await release(owner, await changesTo(working.snapshots), null));
      expect(diff(working.snapshots, await readLive(owner))).toEqual([]);
    });
  });

  describe("rollback", () => {
    test("goes back over an edit, a removal and a new item, more than once", async () => {
      const first = await publish([...base, shelf("a", "A"), shelf("b", "B")]);
      const second = await publish([...base, shelf("a", "A2"), shelf("c", "C")]);
      const restored = await back(first);
      expect(await liveNow()).toEqual(shown([...base, shelf("a", "A"), shelf("b", "B")]));
      await back(second);
      expect(await liveNow()).toEqual(shown([...base, shelf("a", "A2"), shelf("c", "C")]));
      await back(restored);
      expect(await liveNow()).toEqual(shown([...base, shelf("a", "A"), shelf("b", "B")]));
      expect((await counts()).releases).toBe(5);
    });

    test("replays releases in the order they went live, not the order they were made", async () => {
      await publish([...base, shelf("a", "A")]);
      const later = new Date("2999-01-01");
      const early = idOf(
        await release(owner, await changesTo([...base, shelf("a", "A"), shelf("b", "B")]), later),
      );
      const late = await publish([...base, shelf("a", "A2")]);
      await owner.sql`select apply_release(${early})`;
      const both = shown([...base, shelf("a", "A2"), shelf("b", "B")]);
      expect(await liveNow()).toEqual(both);
      expect(Number(early)).toBeLessThan(Number(late));
      expect((await listReleases(owner, 2)).map((item) => item.id)).toEqual([early, late]);
      await back(late);
      expect(await liveNow()).toEqual(shown([...base, shelf("a", "A2")]));
      await back(early);
      expect(await liveNow()).toEqual(both);
    });

    test("refuses a target that never went live, or that changes nothing", async () => {
      const only = await publish(base);
      const at = new Date("2999-01-01");
      const scheduled = idOf(await release(owner, await changesTo([...base, shelf("a", "A")]), at));
      for (const target of [scheduled, "999", "0", "1; drop", "9".repeat(30)]) {
        expect(await rollback(owner, target)).toEqual({ ok: false, reason: "not_applied" });
      }
      expect(await rollback(owner, only)).toEqual({ ok: false, reason: "unchanged" });
      expect((await counts()).releases).toBe(2);
    });

    test("refuses to restore an item that no longer parses", async () => {
      const bad = (await superSql.begin(async (sql) => {
        const [put] = await sql`select snapshot_put('shelf', 'broken', '{}'::jsonb) as hash`;
        const [row] = await sql`insert into releases default values returning id`;
        await sql`insert into release_items values (${row?.id}, 'shelf', 'broken', null,
          ${put?.hash})`;
        await sql`select apply_release(${row?.id})`;
        const [undo] = await sql`insert into releases default values returning id`;
        await sql`insert into release_items values (${undo?.id}, 'shelf', 'broken',
          ${put?.hash}, null)`;
        await sql`select apply_release(${undo?.id})`;
        return row?.id;
      })) as string;
      const result = await rollback(owner, bad);
      expect(result).toMatchObject({ ok: false, reason: "unreadable" });
      expect(await liveNow()).toEqual({});
    });
  });

  describe("history", () => {
    test("lists the newest first, with what each release changed", async () => {
      const first = await publish([...base, shelf("a", "Dune")]);
      const second = await publish([...base, shelf("b", "Emma")]);
      const history = await listReleases(owner, 10);
      expect(history.map((item) => item.id)).toEqual([second, first]);
      expect(history[0]?.state).toBe("applied");
      expect(history[0]?.appliedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
      expect(history[0]?.changes).toEqual([
        { kind: "shelf", id: "a", title: "Dune", change: "removed" },
        { kind: "shelf", id: "b", title: "Emma", change: "new" },
      ]);
      expect(await listReleases(owner, 1)).toHaveLength(1);
    });

    test("bounds the limit", async () => {
      for (const limit of [0, 101, 1.5, Number.NaN]) {
        await expect(listReleases(owner, limit)).rejects.toThrow("limit");
      }
    });
  });

  describe("the build data file", () => {
    test("round trips what is live, with the same bytes for the same state", async () => {
      const blob = await uploadPdf(true);
      const first = await publish([...base, shelf("a", "A"), pdf(blob)]);
      const path = join(folder, "site.json");
      await writeSiteData(web, path);
      const written = readFileSync(path, "utf8");
      const data = loadSite(path);
      expect(shown(data.items)).toEqual(await liveNow());
      expect(data.items.map((item) => item.hash).every((hash) => hash.length === 64)).toBe(true);
      expect(data.blobs).toEqual([{ hash: blob, mime: "application/pdf" }]);
      expect(written).not.toContain("%PDF");
      expect(data.release).toBe(first);
      await writeSiteData(web, path);
      expect(readFileSync(path, "utf8")).toBe(written);
      await publish([...base, shelf("z", "Z")]);
      await writeSiteData(owner, path);
      expect(readFileSync(path, "utf8")).not.toBe(written);
      const restored = await back(first);
      await writeSiteData(web, path);
      expect(loadSite(path)).toEqual({ ...data, release: restored });
      expect(readdirSync(folder).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    });

    test("throws when it is given no path", async () => {
      await expect(writeSiteData(web, "")).rejects.toThrow("path is empty");
    });

    test("records no release, and holds nothing, before the first one", async () => {
      const path = join(folder, "empty.json");
      await writeSiteData(web, path);
      expect(loadSite(path)).toEqual({ release: null, items: [], blobs: [] });
    });

    test("takes the release and its items from one moment", async () => {
      const first = await publish([...base, shelf("a", "Before")]);
      const path = join(folder, "moment.json");
      let writing: Promise<void> | undefined;
      await superSql.begin(async (sql) => {
        await sql`lock table snapshots in access exclusive mode`;
        writing = writeSiteData(web, path);
        await waiting(1);
        const [before] = await sql`select hash from live_items where item_id = 'a'`;
        const [put] = await sql`select snapshot_put('shelf', 'a',
          '{"kind":"book","title":"After","order":0}'::jsonb) as hash`;
        const [row] = await sql`insert into releases default values returning id`;
        await sql`insert into release_items values (${row?.id}, 'shelf', 'a', ${before?.hash},
          ${put?.hash})`;
        await sql`select apply_release(${row?.id})`;
      });
      await writing;
      expect(loadSite(path).release).toBe(first);
      expect(shown(loadSite(path).items)).toEqual(shown([...base, shelf("a", "Before")]));
      expect(await liveNow()).toEqual(shown([...base, shelf("a", "After")]));
    });

    test("leaves no temporary file when it cannot replace the target", async () => {
      await publish(base);
      const target = mkdtempSync(join(folder, "taken-"));
      await expect(writeSiteData(web, target)).rejects.toThrow();
      expect(readdirSync(folder).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    });
  });

  describe("any series of edits, partial releases and rollbacks", () => {
    const ids = ["a", "b", "c"] as const;
    const step = fc.oneof(
      fc.record({
        do: fc.constant("edit" as const),
        id: fc.constantFrom(...ids),
        title: fc.constantFrom("one", "two", null),
      }),
      fc.record({ do: fc.constant("release" as const), pick: fc.subarray([...ids]) }),
      fc.record({ do: fc.constant("rollback" as const), to: fc.nat(20) }),
    );

    test("ends with live equal to a simple model", async () => {
      await fc.assert(
        fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 12 }), async (steps) => {
          await clear();
          const working = new Map<string, string>();
          let model = new Map<string, string>();
          const whole = () => [...base, ...[...working].map(([id, title]) => shelf(id, title))];
          const expected = () =>
            shown([...base, ...[...model].map(([id, title]) => shelf(id, title))]);
          const history = [{ id: await publish(base), state: model }];
          for (const action of steps) {
            if (action.do === "edit") {
              if (action.title === null) working.delete(action.id);
              else working.set(action.id, action.title);
              continue;
            }
            if (action.do === "release") {
              const picked = (await changesTo(whole())).filter((change) =>
                (action.pick as string[]).includes(change.id),
              );
              const result = await release(owner, picked, null);
              if (picked.length === 0) {
                expect(result).toEqual({ ok: false, reason: "empty" });
                continue;
              }
              model = new Map(model);
              for (const { id } of picked) {
                const title = working.get(id);
                if (title === undefined) model.delete(id);
                else model.set(id, title);
              }
              history.push({ id: idOf(result), state: model });
            } else {
              const target = history[action.to % history.length] as (typeof history)[number];
              const result = await rollback(owner, target.id);
              if (Bun.deepEquals(shown(await readLive(owner)), expected()) && !result.ok) {
                expect(result.reason).toBe("unchanged");
                expect(target.state).toEqual(model);
                continue;
              }
              if (!result.ok) throw new Error(`refused: ${result.reason}`);
              model = target.state;
              history.push({ id: result.id, state: model });
            }
            expect(await liveNow()).toEqual(expected());
          }
          expect(await liveNow()).toEqual(expected());
        }),
        { numRuns: 30 },
      );
    }, 120_000);
  });
});
