import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Connection, connect } from "@myblog/db/client";
import { diff } from "@myblog/site/diff";
import { readLive } from "@myblog/site/live";
import { release } from "@myblog/site/release";
import { loadSite } from "@myblog/site/site-data";
import { readWorking } from "@myblog/site/working";
import { createScratchDatabase, type Scratch } from "../../../scripts/scratch-db";
import { indexSite, openSite, sitePaths } from "../lib/site-data";
import { buildSiteData, checkedBytes, chooseSource, mediaName } from "./site-data";

const SCRIPT = join(import.meta.dir, "site-data.ts");
const DEFAULT_ACCENT = ":root{--accent-dark:#f19a7e;--accent-light:#a33923}\n";
const HASH = "a".repeat(64);
const folders: string[] = [];

function folder(): string {
  const path = mkdtempSync(join(tmpdir(), "site-step-"));
  folders.push(path);
  return path;
}

function at<T>(app: string, work: () => T): T {
  const back = process.cwd();
  process.chdir(app);
  try {
    return work();
  } finally {
    process.chdir(back);
  }
}

function put(app: string, path: string, body = "x"): string {
  const full = join(app, path);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, body);
  return full;
}

function tree(app: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(app, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort()
      .map((path) => [
        path.slice(app.length + 1),
        createHash("sha256").update(readFileSync(path)).digest("hex"),
      ]),
  );
}

async function cli(app: string, env: Record<string, string>) {
  const child = Bun.spawn(["bun", SCRIPT], {
    cwd: app,
    env: { PATH: process.env.PATH ?? "", ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { out, err, code };
}

afterAll(() => {
  for (const path of folders) rmSync(path, { recursive: true, force: true });
});

describe("the source setting", () => {
  test("is never guessed", () => {
    for (const env of [{}, { MYBLOG_SITE: "" }, { MYBLOG_SITE: "Live" }]) {
      expect(() => chooseSource(env)).toThrow("MYBLOG_SITE must be live, fixtures or empty.");
    }
  });

  test("live needs an address and never falls back", () => {
    for (const VERCEL_ENV of ["", "production"]) {
      expect(() => chooseSource({ MYBLOG_SITE: "live", VERCEL_ENV })).toThrow(
        "MYBLOG_SITE is live but DATABASE_URL_WEB_READER is not set.",
      );
    }
  });

  test("test sources are refused in a production deploy", () => {
    for (const source of ["fixtures", "empty"] as const) {
      const MYBLOG_SITE = source;
      expect(() => chooseSource({ MYBLOG_SITE, VERCEL_ENV: "production" })).toThrow(
        `MYBLOG_SITE=${MYBLOG_SITE} is refused in a production deploy.`,
      );
      expect(chooseSource({ MYBLOG_SITE, VERCEL_ENV: "preview" })).toBe(source);
    }
  });

  test("a failed run names no address or password", async () => {
    const secret = "s3cretPassw0rd";
    const local = await cli(folder(), {
      MYBLOG_SITE: "fixtures",
      DATABASE_URL_LOCAL: `postgres://postgres:${secret}@127.0.0.1:1/postgres`,
      WEB_READER_PASSWORD: secret,
      INDEXER_PASSWORD: secret,
      OWNER_ADMIN_PASSWORD: secret,
    });
    expect(local.code).toBe(1);
    expect(local.err).toBe("psql could not run its statement on the local database\n");
    expect(local.out).toBe("");

    const unreachable = [
      `postgres://web_reader:${secret}@127.0.0.1:1/postgres`,
      `postgres://web_reader:${secret}@host.invalid:5432/postgres`,
      `postgres://web_reader:${secret}@db.example.com/postgres?sslmode=require`,
    ];
    for (const url of unreachable) {
      const app = folder();
      const run = await cli(app, { MYBLOG_SITE: "live", DATABASE_URL_WEB_READER: url });
      expect(run.code).toBe(1);
      const output = run.out + run.err;
      for (const part of [secret, "127.0.0.1", "host.invalid", "example.com", "postgres://"]) {
        expect(output).not.toContain(part);
      }
      expect(run.err.trim().split("\n")).toHaveLength(1);
      expect(tree(app)).toEqual({});
    }
  }, 60_000);
});

describe("image names", () => {
  test("only an address the media route serves becomes a file", () => {
    expect(mediaName(`/media/${HASH}-640.webp`)).toBe(`${HASH}-640.webp`);
    for (const path of [
      "/media/../resume.pdf",
      `/media/${HASH}-640.webp/x`,
      `/media/${HASH}-640.svg`,
      `/other/${HASH}-640.png`,
    ]) {
      expect(() => mediaName(path)).toThrow("is not an image address");
    }
  });
});

describe("file bytes", () => {
  const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");

  test("must hash to their name, and a résumé must be a PDF", () => {
    const pdf = Buffer.from("%PDF-1.7 sample");
    expect(checkedBytes(hashOf("%PDF-1.7 sample"), pdf, "application/pdf")).toBe(pdf);
    expect(() => checkedBytes(HASH, pdf, "application/pdf")).toThrow(
      `The bytes of file ${HASH} do not match its hash.`,
    );
    expect(() => checkedBytes(hashOf("plain"), Buffer.from("plain"), "application/pdf")).toThrow(
      "The résumé file is not a PDF.",
    );
  });
});

describe("a scratch database", () => {
  const env = {
    DATABASE_URL_LOCAL: "postgres://postgres:x@localhost:1/postgres",
    WEB_READER_PASSWORD: "x",
    INDEXER_PASSWORD: "x",
    OWNER_ADMIN_PASSWORD: "x",
  };

  test("is refused before anything is dropped when its name or server is wrong", () => {
    expect(() => createScratchDatabase("a; drop", env)).toThrow("lower case letters");
    const remote = { ...env, DATABASE_URL_LOCAL: "postgres://postgres:x@db.example.com/postgres" };
    expect(() => createScratchDatabase("scratch", remote)).toThrow("local server only");
    expect(() => createScratchDatabase("scratch", {})).toThrow("DATABASE_URL_LOCAL is not set");
  });
});

describe("before the step", () => {
  test("opening the data says the step has not run", async () => {
    const app = folder();
    expect(() => at(app, indexSite)).toThrow("The site data step has not run");
    await expect(at(app, openSite)).rejects.toThrow("The site data step has not run");
  });
});

describe("the empty source", () => {
  test("writes a site with no release and the default accent, and clears old files", async () => {
    const app = folder();
    put(app, `public/media/${HASH}-640.webp`);
    put(app, "public/resume.pdf");
    put(app, "public/resume.pdf.tmp");

    const written = await buildSiteData({ app, env: { MYBLOG_SITE: "empty" } });

    const paths = sitePaths(app);
    expect(written).toMatchObject({ source: "empty", release: null, images: 0, resume: false });
    expect(loadSite(paths.data)).toEqual({ release: null, items: [], blobs: [] });
    expect(readFileSync(paths.accent, "utf8")).toBe(DEFAULT_ACCENT);
    expect(Object.keys(tree(app))).toEqual([".site/accent.css", ".site/site.json"]);
    expect(at(app, indexSite)).toBeUndefined();
    expect(await at(app, openSite)).toBeUndefined();
  });
});

const adminUrl = process.env.DATABASE_URL_LOCAL ?? "";

const superuser = (url: string): Connection =>
  connect("owner_admin", { DATABASE_URL_OWNER_ADMIN: url });

async function reachable(): Promise<string> {
  if (adminUrl === "") return "DATABASE_URL_LOCAL is not set";
  const probe = superuser(adminUrl);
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
  const message = `site-data.db.test.ts skipped: ${skipReason}. Start the stack and run bun run test:db.`;
  if (process.env.REQUIRE_DB === "1") throw new Error(message);
  console.warn(message);
}

describe.skipIf(skipReason !== "")("a release in a database", () => {
  const name = `site_step_${randomBytes(6).toString("hex")}`;
  let scratch: Scratch;
  let admin: Connection;
  let superSql: Connection["sql"];
  let app: string;

  const live = () => ({
    MYBLOG_SITE: "live",
    DATABASE_URL_WEB_READER: scratch.urlFor("web_reader"),
  });

  async function publish(): Promise<void> {
    const owner = connect("owner_admin", {
      DATABASE_URL_OWNER_ADMIN: scratch.urlFor("owner_admin"),
    });
    try {
      const working = await readWorking(owner);
      expect(working.problems).toEqual([]);
      const changes = diff(working.snapshots, await readLive(owner), working.problems);
      expect(await release(owner, changes, null)).toMatchObject({ ok: true });
    } finally {
      await owner.close();
    }
  }

  async function withdrawImages(): Promise<void> {
    await superSql`update articles set social_asset_id = null,
      body = jsonb_set(body, '{blocks}', coalesce(
        (select jsonb_agg(block) from jsonb_array_elements(body -> 'blocks') block
          where block ->> 'type' <> 'image'), '[]'))`;
    await publish();
  }

  const images = () => readdirSync(sitePaths(app).media).sort();
  const restore: (() => Promise<unknown>)[] = [];

  beforeAll(async () => {
    const { seedFixtureSite } = await import("../../../scripts/scratch-db");
    scratch = createScratchDatabase(name);
    await seedFixtureSite(scratch);
    admin = superuser(scratch.urlFor());
    superSql = admin.sql;
  }, 180_000);

  beforeEach(async () => {
    for (const undo of restore.splice(0).reverse()) await undo();
    app = folder();
  });

  afterAll(async () => {
    await admin?.close();
    scratch?.drop();
  });

  async function changedUntilTheNextTest(change: () => Promise<void>): Promise<void> {
    const rows = await superSql<{ id: string; body: object; social: string | null }[]>`
      select id::text as id, body::text as body, social_asset_id::text as social from articles`;
    const settings = await superSql<{ key: string; value: string }[]>`
      select key, value::text as value from settings`;
    restore.push(async () => {
      for (const row of rows) {
        await superSql`update articles set body = ${row.body as unknown as string}::text::jsonb,
          social_asset_id = ${row.social}::uuid where id::text = ${row.id}`;
      }
      for (const row of settings) {
        await superSql`update settings set value = ${row.value}::text::jsonb where key = ${row.key}`;
      }
      await publish();
    });
    await change();
  }

  test("writes the data, the accent, every image and the résumé", async () => {
    const written = await buildSiteData({ app, env: live() });

    const paths = sitePaths(app);
    const site = loadSite(paths.data);
    expect(site.release).toBe(written.release);
    expect(written.release).not.toBeNull();
    expect(written).toMatchObject({ source: "live", resume: true, removed: [], strangers: [] });
    expect(written.images).toBe(images().length);
    expect(images().length).toBeGreaterThan(0);
    for (const file of images()) {
      expect(file.startsWith(tree(app)[`public/media/${file}`] as string)).toBe(true);
    }
    const pdf = site.items.find((item) => item.kind === "resume_pdf");
    expect(tree(app)["public/resume.pdf"]).toBe(
      (pdf?.data as { blob: string } | undefined)?.blob as string,
    );
    expect(readFileSync(paths.accent, "utf8")).toBe(DEFAULT_ACCENT);
  });

  test("an unchanged release gives the same bytes", async () => {
    await buildSiteData({ app, env: live() });
    const first = tree(app);
    const second = await buildSiteData({ app, env: live() });
    expect(tree(app)).toEqual(first);
    expect(second.removed).toEqual([]);
  });

  test("pages and routes share one opening of the data", async () => {
    await buildSiteData({ app, env: live() });
    const opened = at(app, openSite);
    expect(at(app, openSite)).toBe(opened);
    expect((await opened)?.index.articles.length).toBeGreaterThan(0);
    expect(at(app, indexSite)).toBe(at(app, indexSite));
    expect(at(app, indexSite)?.settings).toMatchObject({
      name: "armansinghal.com",
      origin: "https://armansinghal.com",
    });
  });

  test("a production build refuses a released address that is not public https", async () => {
    await changedUntilTheNextTest(async () => {
      await superSql`update settings
        set value = jsonb_set(value, '{origin}', '"http://localhost:3000"')
        where key = 'site_identity'`;
      await publish();
    });
    const production = { ...live(), VERCEL_ENV: "production" };
    await expect(buildSiteData({ app, env: production })).rejects.toThrow(
      "The released site address must start with https:// in a production deploy.",
    );
    expect((await buildSiteData({ app, env: live() })).release).not.toBeNull();
  });

  test("a withdrawn image is removed, and a stranger's file is left and named", async () => {
    await buildSiteData({ app, env: live() });
    const [before] = images();
    put(app, "public/media/notes.txt");
    put(app, `public/media/${HASH}-640.webp.0123456789ab.tmp`);
    put(app, ".site/mine.md");
    put(app, "public/robots.txt");
    await changedUntilTheNextTest(withdrawImages);

    const written = await buildSiteData({ app, env: live() });

    expect(images()).toEqual(["notes.txt"]);
    expect(written.images).toBe(0);
    expect(written.removed).toEqual(
      [`public/media/${before}`, `public/media/${HASH}-640.webp.0123456789ab.tmp`].sort(),
    );
    expect(written.strangers).toEqual([".site/mine.md", "public/media/notes.txt"]);
    expect(existsSync(join(app, "public/robots.txt"))).toBe(true);
  });

  test("a résumé switched off takes its PDF with it", async () => {
    await buildSiteData({ app, env: live() });
    await changedUntilTheNextTest(async () => {
      await superSql`update settings set value = value || '{"resume": false}'
        where key = 'site_features'`;
      await publish();
    });

    const written = await buildSiteData({ app, env: live() });

    expect(written.resume).toBe(false);
    expect(written.removed).toEqual(["public/resume.pdf"]);
    expect(existsSync(sitePaths(app).resume)).toBe(false);
  });

  test("a release applied while the step runs does not mix in", async () => {
    await buildSiteData({ app, env: live() });
    const before = tree(app);
    rmSync(app, { recursive: true });
    let published = false;

    await changedUntilTheNextTest(async () => {
      await buildSiteData({
        app,
        env: live(),
        whileReading: async () => {
          await withdrawImages();
          published = true;
        },
      });
    });

    expect(published).toBe(true);
    expect(tree(app)).toEqual(before);
  });

  test("bytes that do not match their hash stop the step before it writes", async () => {
    await buildSiteData({ app, env: live() });
    const before = tree(app);
    const [blob] = await superSql<{ hash: string; bytes: Uint8Array }[]>`
      select hash, bytes from blobs where mime = 'image/png'`;
    await superSql`alter table blobs drop constraint blobs_hash_check`;
    await superSql`update blobs set bytes = bytes || ${Buffer.from("x")}
      where hash = ${blob?.hash ?? ""}`;
    restore.push(async () => {
      await superSql`update blobs set bytes = ${Buffer.from(blob?.bytes ?? [])}
        where hash = ${blob?.hash ?? ""}`;
      await superSql`alter table blobs add constraint blobs_hash_check
        check (hash = encode(sha256(bytes), 'hex'))`;
    });
    const empty = folder();

    for (const target of [app, empty]) {
      await expect(buildSiteData({ app: target, env: live() })).rejects.toThrow(
        `The bytes of file ${blob?.hash} do not match its hash.`,
      );
    }
    expect(tree(app)).toEqual(before);
    expect(tree(empty)).toEqual({});
  });

  test("an address that is not the reader's is refused", async () => {
    await expect(
      buildSiteData({
        app,
        env: { MYBLOG_SITE: "live", DATABASE_URL_WEB_READER: scratch.urlFor("owner_admin") },
      }),
    ).rejects.toThrow("DATABASE_URL_WEB_READER connects as owner_admin");
    expect(tree(app)).toEqual({});
  });

  const fixtureEnv = () =>
    Object.fromEntries(
      ["DATABASE_URL_LOCAL", "WEB_READER_PASSWORD", "INDEXER_PASSWORD", "OWNER_ADMIN_PASSWORD"].map(
        (key) => [key, process.env[key] ?? ""],
      ),
    );

  test("the fixtures source releases fixtures/ and drops its database", async () => {
    const env = fixtureEnv();
    const names = async () =>
      (
        await superSql<{ n: string }[]>`
        select datname as n from pg_database where datname like 'site\_fixtures\_%' order by 1`
      ).map((row) => row.n);
    const before = await names();

    const run = await cli(app, { ...env, MYBLOG_SITE: "fixtures" });

    expect(run.err).toBe("");
    expect(run.code).toBe(0);
    const site = loadSite(sitePaths(app).data);
    const kinds = new Set(site.items.map((item) => item.kind));
    for (const kind of ["article", "project", "shelf", "contact", "asset", "resume_pdf", "site"]) {
      expect(kinds).toContain(kind as never);
    }
    expect(images().length).toBe(1);
    const projects = site.items.filter((item) => item.kind === "project");
    expect(projects.map((item) => (item.data as { slug: string }).slug).sort()).toEqual([
      "fourth-sample",
      "md2x",
      "sift",
      "troupekit",
    ]);
    expect(projects.every((item) => "repositoryUrl" in item.data)).toBe(true);
    const titles = site.items
      .filter((item) => item.kind === "shelf")
      .map((item) => (item.data as { title: string }).title);
    expect(titles).toContain("Sample bad link film");
    expect(titles).not.toContain("Sample private game");
    expect(at(app, indexSite)?.on("chat")).toBe(true);
    expect(await names()).toEqual(before);
  }, 180_000);
});
