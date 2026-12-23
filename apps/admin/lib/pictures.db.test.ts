import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeAll, connect } from "@myblog/db/client";
import { diff } from "@myblog/site/diff";
import { readLive } from "@myblog/site/live";
import { release } from "@myblog/site/release";
import { readWorking } from "@myblog/site/working";
import { NextRequest } from "next/server";
import sharp from "sharp";
import {
  createScratchDatabase,
  type Scratch,
  seedFixtureSite,
} from "../../../scripts/scratch-db.ts";
import { buildSiteData } from "../../web/scripts/site-data.ts";
import { proxy } from "../proxy.ts";
import { createDatabase, type Database } from "./database.ts";
import { LIMITS, processPicture } from "./picture.ts";
import {
  listPictures,
  listRoute,
  mediaRoute,
  type PictureDeps,
  pictureRoute,
  uploadRoute,
} from "./pictures.ts";

const adminUrl = process.env.DATABASE_URL_LOCAL ?? "";

async function reachable(): Promise<string> {
  if (adminUrl === "") return "DATABASE_URL_LOCAL is not set";
  const probe = connect("owner_admin", { DATABASE_URL_OWNER_ADMIN: adminUrl });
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
if (skipReason !== "" && process.env.REQUIRE_DB === "1") {
  throw new Error(`pictures.db.test.ts: ${skipReason}`);
}

type Answer = {
  status: string;
  version?: string;
  value?: { id: string; name?: string; duplicate?: boolean; leavesLive?: boolean; note?: string };
  problems?: { path: string; reason: string }[];
};

const picture = (width = 800, height = 500) =>
  sharp(randomBytes(width * height * 3), { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();

const doc = (...blocks: object[]) => JSON.stringify({ version: 1, blocks });
const image = (assetId: string) => ({
  id: randomUUID(),
  type: "image",
  assetId,
  alt: "Sample",
  size: "text",
});

const uploadRequest = (
  body: Buffer | ReadableStream<Uint8Array>,
  { name = "sample.png", headers = {} as Record<string, string> } = {},
) =>
  new Request("http://admin.localhost:4100/pictures/upload", {
    method: "POST",
    headers: {
      "content-type": "application/octet-stream",
      "x-picture-name": encodeURIComponent(name),
      ...headers,
    },
    body,
    duplex: "half",
  } as RequestInit);

describe.skipIf(skipReason !== "")("the picture library in the database", () => {
  let scratch: Scratch;
  let database: Database;
  let admin: ReturnType<typeof connect>;
  let route: ReturnType<typeof pictureRoute>;
  const logged: string[] = [];
  const log = (message: string, detail: unknown) => {
    logged.push(`${message} ${JSON.stringify(detail)}`);
  };

  const sql = () => admin.sql;
  const open = (name: string) => {
    const made = createScratchDatabase(`${name}_${randomBytes(6).toString("hex")}`);
    return { made, use: createDatabase(() => made.urlFor("owner_admin")) };
  };

  beforeAll(() => {
    const made = open("pictures");
    scratch = made.made;
    database = made.use;
    route = pictureRoute({ database, log });
    admin = connect("owner_admin", { DATABASE_URL_OWNER_ADMIN: scratch.urlFor() });
  }, 120_000);

  beforeEach(async () => {
    logged.length = 0;
    await sql()`delete from articles`;
    await sql()`delete from notes_unfinished`;
    await sql()`delete from pages`;
    await sql()`delete from profile`;
    await sql()`delete from media_assets`;
    await sql()`delete from blobs b
      where not exists (select from snapshots s where b.hash = any (s.blobs))`;
  });

  afterAll(async () => {
    await admin.close();
    await closeAll();
    scratch.drop();
  });

  async function send(request: Request, deps: PictureDeps = {}) {
    const response = await uploadRoute({ database, log, ...deps })(request);
    return { code: response.status, ...((await response.json()) as Answer) };
  }

  async function add(bytes: Buffer, name = "sample.png"): Promise<string> {
    const answer = await send(uploadRequest(bytes, { name }));
    expect(answer.status).toBe("saved");
    return answer.value?.id as string;
  }

  async function change(value: object, version: string | null, save = randomUUID()) {
    const response = await route(
      new Request("http://admin.localhost:4100/pictures/save", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ save, version, value }),
      }),
    );
    return (await response.json()) as Answer;
  }

  const listed = async (id: string) =>
    (await listPictures(database)).find((entry) => entry.id === id);
  const versionOf = async (id: string) => (await listed(id))?.version as string;
  const remove = async (id: string) => change({ op: "remove", id }, await versionOf(id));

  async function counts() {
    const [row] = await sql()<{ assets: number; variants: number; blobs: number }[]>`
      select (select count(*)::int from media_assets) as assets,
        (select count(*)::int from media_variants) as variants,
        (select count(*)::int from blobs) as blobs`;
    return row;
  }
  const NOTHING = { assets: 0, variants: 0, blobs: 0 };

  const addPage = (slug: string, body: string) =>
    sql()`insert into pages (slug, title, body) values (${slug}, ${`Page ${slug}`}, ${body}::text::jsonb)`;

  test("an upload is stored once, named and listed without alt text", async () => {
    const answer = await send(uploadRequest(await picture(), { name: "My_Photo.PNG" }));
    expect(answer).toMatchObject({ code: 200, status: "saved", value: { duplicate: false } });
    const entry = await listed(answer.value?.id as string);
    expect(entry).toMatchObject({
      name: "My_Photo",
      alt: "",
      caption: null,
      missingAlt: true,
      version: answer.version,
      width: 800,
      height: 500,
      uses: [],
      live: false,
    });
    expect(entry?.variants.map((v) => v.width)).toEqual([688, 800]);
    expect(entry?.variants[0]?.src).toMatch(/^\/media\/[0-9a-f]{64}-688\.webp$/);
    expect(await counts()).toEqual({ assets: 1, variants: 2, blobs: 2 });
    const [audit] =
      await sql()`select action, subject_id from audit_events order by id desc limit 1`;
    expect(audit).toEqual({ action: "picture.add", subject_id: answer.value?.id });
  });

  test.each([
    ["../secret/folder/holiday.jpeg", "holiday"],
    ["C:\\tmp\\a\u202e\u0007b   c.png", "ab c"],
    [`${"é".repeat(300)}.png`, "é".repeat(200)],
    [".png", "Picture"],
    ["", "Picture"],
  ])("the name %p is cleaned", async (sent, kept) => {
    const answer = await send(uploadRequest(await picture(20, 20), { name: sent }));
    expect(answer.value?.name).toBe(kept);
  });

  test("the list address answers the library, and a failure without its cause", async () => {
    const id = await add(await picture(100, 80));
    const answer = await listRoute({ database, log })();
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(await answer.json()).toEqual({ pictures: await listPictures(database) });
    expect((await listPictures(database))[0]?.id).toBe(id);

    const down: Database = () => Promise.reject(new TypeError("sample secret"));
    const refused = await listRoute({ database: down, log })();
    expect(refused.status).toBe(500);
    expect(await refused.text()).not.toContain("sample secret");
    expect(logged.join()).not.toContain("sample secret");
  });

  test("the same picture twice gives the entry that is there", async () => {
    const bytes = await picture(400, 300);
    const first = await add(bytes, "one.png");
    const retagged = await sharp(bytes)
      .png()
      .withExif({ IFD0: { Make: "Other" } })
      .toBuffer();
    const again = await send(uploadRequest(retagged, { name: "two.png" }));
    expect(again).toMatchObject({ status: "saved", value: { id: first, duplicate: true } });
    expect(again.value?.note).toBe("This picture is already in the library as one.");
    expect(await counts()).toEqual({ assets: 1, variants: 1, blobs: 1 });
  });

  test("uploads at once are worked on one at a time", async () => {
    const same = await picture(300, 200);
    const other = await picture(310, 200);
    let busy = 0;
    let most = 0;
    const prepare: PictureDeps["prepare"] = async (bytes) => {
      most = Math.max(most, ++busy);
      const result = await processPicture(bytes);
      busy -= 1;
      return result;
    };
    const answers = await Promise.all(
      [same, same, other].map((bytes) => send(uploadRequest(bytes), { prepare })),
    );
    expect(answers.map((a) => a.status)).toEqual(["saved", "saved", "saved"]);
    expect(answers.filter((a) => a.value?.duplicate)).toHaveLength(1);
    expect(most).toBe(1);
    expect(await counts()).toEqual({ assets: 2, variants: 2, blobs: 2 });
  });

  test("a body over the limit is cut off while it is read, whatever the header says", async () => {
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(1024 * 1024));
      },
    });
    expect(await send(uploadRequest(endless))).toMatchObject({ code: 413, status: "invalid" });
    expect(pulled).toBeLessThan(LIMITS.receivedBytes / (1024 * 1024) + 5);
    expect(await counts()).toEqual(NOTHING);
  });

  test("a declared length over the limit is refused before reading", async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull: () => {
          pulled += 1;
        },
      },
      { highWaterMark: 0 },
    );
    const headers = { "content-length": String(LIMITS.receivedBytes + 1) };
    expect((await send(uploadRequest(body, { headers }))).code).toBe(413);
    expect(pulled).toBe(0);
  });

  test.each([
    ["shorter", 10],
    ["longer", -10],
  ])("a body %s than its declared length is refused", async (_, off) => {
    const bytes = await picture(50, 50);
    const headers = { "content-length": String(bytes.length + off) };
    const answer = await send(uploadRequest(bytes, { headers }));
    expect(answer).toMatchObject({ code: 400, status: "invalid" });
    expect(answer.problems?.[0]?.reason).toContain("did not arrive whole");
    expect(await counts()).toEqual(NOTHING);
  });

  test("a cancelled upload and a stalled one leave nothing and free the queue", async () => {
    const half = (await picture(50, 50)).subarray(0, 100);
    const cancelled = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(half);
        setTimeout(() => controller.error(new Error("aborted")), 10);
      },
    });
    expect((await send(uploadRequest(cancelled))).code).toBe(400);
    const stalled = new ReadableStream<Uint8Array>({
      start: (controller) => controller.enqueue(half),
    });
    expect((await send(uploadRequest(stalled), { readTimeoutMs: 50 })).code).toBe(408);
    expect(await counts()).toEqual(NOTHING);
    await add(await picture(50, 50));
  });

  test("the wrong content type and a refused picture store nothing", async () => {
    const headers = { "content-type": "image/png" };
    expect((await send(uploadRequest(await picture(), { headers }))).code).toBe(415);
    const answer = await send(uploadRequest(Buffer.from("<svg/>"), { name: "x.png" }));
    expect(answer).toMatchObject({ code: 422, status: "invalid" });
    expect(answer.problems?.[0]?.reason).toContain("SVG");
    expect(await counts()).toEqual(NOTHING);
  });

  test.each(["blobs", "media_assets", "media_variants", "audit_events"])(
    "a failure writing %s leaves nothing and says nothing about the file",
    async (table) => {
      await sql().unsafe(`create function public.boom() returns trigger language plpgsql
        as $$ begin raise exception 'boom'; end $$;
        create trigger boom before insert on public.${table}
        for each row execute function public.boom()`);
      try {
        const answer = await send(uploadRequest(await picture(), { name: "private-name.png" }));
        expect(answer).toMatchObject({ code: 500, status: "unexpected" });
      } finally {
        await sql().unsafe("drop function public.boom() cascade");
      }
      expect(await counts()).toEqual(NOTHING);
      expect(logged).toHaveLength(1);
      expect(logged[0]).not.toContain("private-name");
      await add(await picture(40, 40));
    },
  );

  test("a processor that returns no size trips the store", async () => {
    const prepare: PictureDeps["prepare"] = async () => ({ ok: true, variants: [] });
    expect((await send(uploadRequest(await picture()), { prepare })).status).toBe("unexpected");
    expect(logged[0]).toContain("AssertionError");
  });

  async function swallowing(timing: string, use: () => Promise<void>): Promise<void> {
    await sql().unsafe(`create function public.hush() returns trigger language plpgsql
      as $$ begin return null; end $$;
      create trigger hush before ${timing} on public.media_assets
      for each row execute function public.hush()`);
    try {
      await use();
    } finally {
      await sql().unsafe("drop function public.hush() cascade");
    }
  }

  test("an insert or update that answers no row trips its check", async () => {
    await swallowing("insert", async () => {
      expect((await send(uploadRequest(await picture()))).status).toBe("unexpected");
    });
    expect(logged[0]).toContain("AssertionError");
    expect(await counts()).toEqual(NOTHING);
    const id = await add(await picture(60, 60));
    await swallowing("update", async () => {
      const edit = { op: "edit", id, name: "n", alt: "", caption: "" };
      expect((await change(edit, await versionOf(id))).status).toBe("unexpected");
    });
  });

  test("a connection with the wrong role stores nothing", async () => {
    const reader = createDatabase(() => scratch.urlFor("web_reader"));
    const answer = await send(uploadRequest(await picture()), { database: reader });
    expect(answer.status).toBe("unexpected");
    expect(await counts()).toEqual(NOTHING);
    const request = new Request(`http://admin.localhost:4100/media/${"0".repeat(64)}-1.webp`);
    expect((await mediaRoute({ database: reader, log })(request)).status).toBe(500);
  });

  test.each(["upload", "save"])("a foreign origin cannot reach %s", (route) => {
    for (const origin of ["http://evil.example", "http://admin.localhost:4101"]) {
      const response = proxy(
        new NextRequest(`http://admin.localhost:4100/pictures/${route}`, {
          method: "POST",
          headers: { host: "admin.localhost:4100", origin },
        }),
      );
      expect(response.status).toBe(403);
    }
  });

  test("the list is refused without the access key and for a foreign host", () => {
    const before = process.env.ADMIN_KEY;
    process.env.ADMIN_KEY = randomBytes(32).toString("hex");
    try {
      for (const host of ["admin.localhost:4100", "evil.example"]) {
        const url = "http://admin.localhost:4100/pictures/list";
        expect(proxy(new NextRequest(url, { headers: { host } })).status).toBe(403);
      }
    } finally {
      if (before === undefined) delete process.env.ADMIN_KEY;
      else process.env.ADMIN_KEY = before;
    }
  });

  test("name, alt text and caption are changed with a version check", async () => {
    const id = await add(await picture());
    const first = await versionOf(id);
    const edit = { op: "edit", id, name: " New  name ", alt: "A dot", caption: "" };
    const saved = await change(edit, first);
    expect(saved.status).toBe("saved");
    expect(await listed(id)).toMatchObject({
      name: "New name",
      alt: "A dot",
      caption: null,
      missingAlt: false,
      version: saved.version,
    });
    expect(await change({ ...edit, alt: "Late" }, first)).toEqual({
      status: "conflict",
      version: saved.version,
    } as Answer);
    expect((await change(edit, null)).status).toBe("invalid");
    expect((await change({ ...edit, id: randomUUID() }, first)).status).toBe("not_found");
    expect((await listed(id))?.alt).toBe("A dot");
  });

  test.each([
    ["name", { name: "  " }],
    ["name", { name: "x".repeat(201) }],
    ["alt", { alt: "x".repeat(501) }],
    ["alt", { alt: "a\u0000b" }],
    ["caption", { caption: "x".repeat(501) }],
    ["id", { id: "1 or 1=1" }],
  ])("a bad %s is refused", async (path, over) => {
    const value = { op: "edit", id: randomUUID(), name: "n", alt: "", caption: "", ...over };
    const answer = await change(value, "1");
    expect(answer.problems?.map((p) => p.path)).toEqual([path]);
  });

  test("every place that uses a picture is listed and keeps it from removal", async () => {
    const id = await add(await picture());
    const nested = {
      id: "l1",
      type: "list",
      ordered: false,
      items: [{ content: [], children: [image(id)] }],
    };
    await sql()`insert into articles (slug, title, body, social_asset_id)
      values ('draft-essay', 'Draft essay', ${doc(nested)}::text::jsonb, ${id})`;
    await sql()`insert into notes_unfinished (slug, status, last_touched, body)
      values ('open-note', 'exploring', '2026-01-01', ${doc(image(id))}::text::jsonb)`;
    await addPage("about", doc(image(id)));
    await sql()`insert into profile (name, body) values ('Sample', ${doc(image(id))}::text::jsonb)`;
    const uses = (await listed(id))?.uses.map(({ kind, title, place }) => [kind, title, place]);
    expect(uses).toEqual([
      ["essay", "Draft essay", "body"],
      ["essay", "Draft essay", "social image"],
      ["page", "Page about", "body"],
      ["profile", "Sample", "body"],
      ["unfinished note", "open-note", "body"],
    ]);
    const refused = await remove(id);
    expect(refused.status).toBe("invalid");
    expect(refused.problems?.map((p) => p.reason)).toEqual(
      uses?.map(([kind, title, place]) =>
        expect.stringContaining(`${kind} "${title}" (${place})`),
      ) as string[],
    );
    expect(await counts()).toEqual({ assets: 1, variants: 2, blobs: 2 });
    const [social] = await sql()`select social_asset_id::text as id from articles`;
    expect(social?.id).toBe(id);
  });

  test("removing an unused picture removes its bytes, once per request", async () => {
    const id = await add(await picture());
    const other = await add(await picture(100, 100));
    const version = await versionOf(id);
    expect((await change({ op: "remove", id }, "1999-01-01 00:00:00+00")).status).toBe("conflict");
    const save = randomUUID();
    const answer = await change({ op: "remove", id }, version, save);
    expect(answer).toMatchObject({ status: "saved", value: { id, leavesLive: false } });
    expect(await change({ op: "remove", id }, version, save)).toEqual(answer);
    expect(await counts()).toEqual({ assets: 1, variants: 1, blobs: 1 });
    expect(await listed(other)).toBeDefined();
  });

  test("bytes another entry shares stay", async () => {
    const id = await add(await picture(100, 100));
    await sql()`with copy as (insert into media_assets (name) values ('copy') returning id)
      insert into media_variants (asset_id, width, height, blob_hash)
      select copy.id, v.width, v.height, v.blob_hash from copy, media_variants v`;
    expect((await remove(id)).status).toBe("saved");
    expect(await counts()).toEqual({ assets: 1, variants: 1, blobs: 1 });
  });

  test("a failure while removing leaves the entry whole", async () => {
    const id = await add(await picture());
    await sql().unsafe(`create function public.boom() returns trigger language plpgsql
      as $$ begin raise exception 'boom'; end $$;
      create trigger boom before delete on public.blobs
      for each row execute function public.boom()`);
    try {
      expect((await remove(id)).status).toBe("unexpected");
    } finally {
      await sql().unsafe("drop function public.boom() cascade");
    }
    expect(await counts()).toEqual({ assets: 1, variants: 2, blobs: 2 });
  });

  test("the admin serves stored pictures and nothing else", async () => {
    const id = await add(await picture(100, 100));
    const src = (await listed(id))?.variants[0]?.src as string;
    const get = (path: string) =>
      mediaRoute({ database, log })(new Request(`http://admin.localhost:4100${path}`));
    const found = await get(src);
    expect(found.status).toBe(200);
    expect(found.headers.get("content-type")).toBe("image/webp");
    expect(found.headers.get("x-content-type-options")).toBe("nosniff");
    expect(found.headers.get("cache-control")).toBe("no-store");
    const bytes = Buffer.from(await found.arrayBuffer());
    expect(src).toContain(createHash("sha256").update(bytes).digest("hex"));

    const pdf = Buffer.from("%PDF-1.7 private");
    const hash = createHash("sha256").update(pdf).digest("hex");
    await sql()`insert into blobs (hash, mime, bytes) values (${hash}, 'application/pdf', ${pdf})`;
    await sql()`insert into media_variants (asset_id, width, height, blob_hash)
      values (${id}, 7, 7, ${hash})`;
    for (const path of [
      `/media/${hash}-7.webp`,
      `/media/${hash}-7.pdf`,
      src.replace("-100.", "-101."),
      src.replace(".webp", ".png"),
      "/media/nothing",
      "/media/%E0%A4%A",
    ]) {
      expect((await get(path)).status).toBe(404);
    }
  });

  async function publish(made: Scratch): Promise<void> {
    const owner = connect("owner_admin", { DATABASE_URL_OWNER_ADMIN: made.urlFor("owner_admin") });
    try {
      const working = await readWorking(owner);
      expect(working.problems).toEqual([]);
      const changes = diff(working.snapshots, await readLive(owner), working.problems);
      expect(await release(owner, changes, null)).toMatchObject({ ok: true });
    } finally {
      await owner.close();
    }
  }

  test("a picture only the live site shows can go, and its released bytes stay", async () => {
    const id = await add(await picture(120, 90));
    await sql()`insert into profile (name) values ('Sample Person')`;
    await addPage("shows", doc(image(id)));
    await publish(scratch);
    await sql()`update pages set body = ${doc()}::text::jsonb`;
    expect(await listed(id)).toMatchObject({ live: true, uses: [] });
    const answer = await remove(id);
    expect(answer.value).toMatchObject({ leavesLive: true });
    expect(answer.value?.note).toContain("leaves the site at the next Make it live");
    expect(await counts()).toEqual({ assets: 0, variants: 0, blobs: 1 });
    expect(await sql()`select hash from public_blobs`).toHaveLength(1);
    await publish(scratch);
    expect(await sql()`select from live_items where kind = 'asset'`).toHaveLength(0);
    expect(await counts()).toEqual({ assets: 0, variants: 0, blobs: 1 });
  }, 60_000);

  test("a release that lists the bytes during a removal keeps them", async () => {
    const id = await add(await picture(130, 90));
    const version = await versionOf(id);
    const releaser = connect("owner_admin", {
      DATABASE_URL_OWNER_ADMIN: scratch.urlFor("owner_admin"),
    });
    try {
      const locked = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      const listing = releaser.sql.begin(async (tx) => {
        await tx`select snapshot_put('asset', ${id}, '{}'::jsonb,
          array(select blob_hash from media_variants where asset_id = ${id}))`;
        locked.resolve();
        await finish.promise;
      });
      await locked.promise;
      const removal = change({ op: "remove", id }, version);
      await Bun.sleep(300);
      finish.resolve();
      await listing;
      expect((await removal).status).toBe("saved");
      const [kept] = await sql()`select count(*)::int as n from blobs b
        where exists (select from snapshots s where s.item_id = ${id} and b.hash = any (s.blobs))`;
      expect(kept?.n).toBe(1);
    } finally {
      await releaser.close();
    }
  });

  test("an uploaded picture in an essay reaches the built site", async () => {
    const { made, use } = open("pictures_site");
    const app = mkdtempSync(join(tmpdir(), "pictures-site-"));
    const superuser = connect("owner_admin", { DATABASE_URL_OWNER_ADMIN: made.urlFor() });
    try {
      await seedFixtureSite(made);
      const answer = await send(uploadRequest(await picture(1500, 900)), { database: use });
      const id = answer.value?.id as string;
      const placed = await superuser.sql`update articles
        set body = jsonb_set(body, '{blocks}', (body -> 'blocks') ||
          ${JSON.stringify([image(id)])}::text::jsonb)
        where id = (select id from articles where state = 'ready' order by slug limit 1)`;
      expect(placed.count).toBe(1);
      await publish(made);
      await buildSiteData({
        app,
        env: { MYBLOG_SITE: "live", DATABASE_URL_WEB_READER: made.urlFor("web_reader") },
      });
      const stored = await superuser.sql<{ width: number; hash: string; bytes: Buffer }[]>`
        select v.width, b.hash, b.bytes from media_variants v join blobs b on b.hash = v.blob_hash
        where v.asset_id = ${id} order by v.width`;
      expect(stored.map((row) => row.width)).toEqual([688, 1376, 1500]);
      const written = await readdir(join(app, "public/media"));
      for (const { width, hash, bytes } of stored) {
        const file = `${hash}-${width}.webp`;
        expect(written).toContain(file);
        expect(Buffer.compare(await readFile(join(app, "public/media", file)), bytes)).toBe(0);
      }
    } finally {
      await superuser.close();
      made.drop();
      rmSync(app, { recursive: true, force: true });
    }
  }, 180_000);

  test("a removal cannot go live without the essay change that stopped using the picture", async () => {
    const { made, use } = open("pictures_partial");
    const superuser = connect("owner_admin", { DATABASE_URL_OWNER_ADMIN: made.urlFor() });
    const owner = connect("owner_admin", { DATABASE_URL_OWNER_ADMIN: made.urlFor("owner_admin") });
    try {
      await seedFixtureSite(made);
      const sent = await send(uploadRequest(await picture(900, 600)), { database: use });
      const id = sent.value?.id as string;
      const [essay] = await superuser.sql<{ id: string; body: object }[]>`
        select id::text as id, body from articles where state = 'ready' order by slug limit 1`;
      const write = (body: unknown) =>
        superuser.sql`update articles set body = ${JSON.stringify(body)}::text::jsonb
          where id = ${essay?.id as string}`;
      const before = essay?.body as { blocks: object[] };
      await write({ ...before, blocks: [...before.blocks, image(id)] });
      await publish(made);
      const shown = await superuser.sql`select hash from public_blobs order by hash`;

      await write(before);
      const entry = (await listPictures(use)).find((each) => each.id === id);
      const removed = await pictureRoute({ database: use, log })(
        new Request("http://admin.localhost:4100/pictures/save", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            save: randomUUID(),
            version: entry?.version,
            value: { op: "remove", id },
          }),
        }),
      );
      expect(await removed.json()).toMatchObject({ value: { leavesLive: true } });

      const working = await readWorking(owner);
      const changes = diff(working.snapshots, await readLive(owner), working.problems);
      const onlyRemoval = changes.filter((each) => each.kind === "asset");
      expect(onlyRemoval).toHaveLength(1);
      const refused = await release(owner, onlyRemoval, null);
      expect(refused).toMatchObject({
        ok: false,
        reason: "invalid",
        problems: [{ kind: "article", path: "body" }],
      });
      expect(await superuser.sql`select from live_items where item_id = ${id}`).toHaveLength(1);
      expect(await superuser.sql`select hash from public_blobs order by hash`).toEqual(shown);

      expect(await release(owner, changes, null)).toMatchObject({ ok: true });
      expect(await superuser.sql`select from live_items where item_id = ${id}`).toHaveLength(0);
    } finally {
      await owner.close();
      await superuser.close();
      made.drop();
    }
  }, 180_000);
});
