import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readdir, rm } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import { assertRole, connect, DatabaseUrlError, type Env } from "@myblog/db/client";
import { UnreadableItem } from "@myblog/site/live";
import { releasedData } from "@myblog/site/pages/released";
import { indexSite, mediaFiles, resumePdf } from "@myblog/site/pages/site";
import { DEFAULT_SITE_DESIGN } from "@myblog/site/settings";
import { encodeSite, readSiteData, type SiteData, writeWhole } from "@myblog/site/site-data";
import { accentCss, activeTemplateId } from "@myblog/templates/registry";
import { CERTIFICATE } from "../lib/certificate.ts";
import { sitePaths } from "../lib/site-data";
import { CertificateError, writeCertificate } from "./certificate.ts";

export class SiteStepError extends Error {}

export type Source = "live" | "fixtures" | "empty";

export type Written = {
  readonly source: Source;
  readonly release: string | null;
  readonly images: number;
  readonly resume: boolean;
  readonly removed: readonly string[];
  readonly strangers: readonly string[];
};

type Options = {
  readonly app: string;
  readonly env: Env;
  /**
   * Runs while the release is still being read, so a test can publish in between.
   */
  readonly whileReading?: () => Promise<void>;
};

type Release = {
  readonly data: SiteData;
  readonly images: ReadonlyMap<string, Uint8Array>;
  readonly pdf?: Uint8Array;
  readonly css: string;
};

const SOURCES: readonly Source[] = ["live", "fixtures", "empty"];
const TEMPORARY = String.raw`(\.[0-9a-f]{12}\.tmp)?`;
const IMAGE = String.raw`[0-9a-f]{64}-[1-9][0-9]*\.(webp|png|jpg)`;
const IMAGE_PATH = new RegExp(`^/media/(${IMAGE})$`);
const OWN_IMAGES = new RegExp(`^${IMAGE}${TEMPORARY}$`);
const OWN_DATA = new RegExp(String.raw`^(site\.json|accent\.css|db-ca\.crt)${TEMPORARY}$`);
const OWN_RESUME_LEFTOVERS = /^resume\.pdf(\.[0-9a-f]{12})?\.tmp$/;

export function chooseSource(env: Env): Source {
  const source = SOURCES.find((known) => known === env.MYBLOG_SITE);
  if (!source) throw new SiteStepError("MYBLOG_SITE must be live, fixtures or empty.");
  if (source !== "live" && env.VERCEL_ENV === "production") {
    throw new SiteStepError(`MYBLOG_SITE=${source} is refused in a production deploy.`);
  }
  if (source === "live" && (env.DATABASE_URL_WEB_READER ?? "") === "") {
    throw new SiteStepError("MYBLOG_SITE is live but DATABASE_URL_WEB_READER is not set.");
  }
  return source;
}

/**
 * The file name of an image address, which can never leave its folder.
 */
export function mediaName(path: string): string {
  const name = IMAGE_PATH.exec(path)?.[1];
  assert.ok(name !== undefined, `${path} is not an image address`);
  return name;
}

export function checkedBytes(hash: string, bytes: Uint8Array, mime: string): Uint8Array {
  if (createHash("sha256").update(bytes).digest("hex") !== hash) {
    throw new SiteStepError(`The bytes of file ${hash} do not match its hash.`);
  }
  if (mime === "application/pdf" && Buffer.from(bytes.subarray(0, 5)).toString() !== "%PDF-") {
    throw new SiteStepError("The résumé file is not a PDF.");
  }
  return bytes;
}

function checkOrigin(data: SiteData, env: Env): void {
  const origin = indexSite(data)?.settings.origin;
  if (env.VERCEL_ENV === "production" && origin && !origin.startsWith("https://")) {
    throw new SiteStepError(
      "The released site address must start with https:// in a production deploy.",
    );
  }
}

function cssFor(data: SiteData, env: Env): string {
  const settings = indexSite(data)?.settings;
  return accentCss(
    activeTemplateId(settings?.templateId, env),
    settings?.accent ?? DEFAULT_SITE_DESIGN.accent,
  );
}

const nothing = (env: Env): Release => {
  const data = { release: null, items: [], blobs: [] };
  return { data, images: new Map(), css: cssFor(data, env) };
};

async function readRelease({ env, whileReading }: Options): Promise<Release> {
  const connection = connect("web_reader", env);
  try {
    await assertRole(connection);
    return await connection.sql.begin("isolation level repeatable read read only", async (sql) => {
      const data = releasedData(await readSiteData(sql));
      checkOrigin(data, env);
      await whileReading?.();
      const index = indexSite(data);
      const bytesOf = async (hash: string, mime: string) => {
        const [row] = await sql<{ bytes: Uint8Array }[]>`
          select bytes from public_blobs where hash = ${hash}`;
        return checkedBytes(hash, row?.bytes ?? new Uint8Array(), mime);
      };
      const images = new Map<string, Uint8Array>();
      for (const file of index ? mediaFiles(index) : []) {
        images.set(mediaName(file.path), await bytesOf(file.hash, file.mime));
      }
      const hash = index ? resumePdf(index) : undefined;
      const pdf = hash === undefined ? {} : { pdf: await bytesOf(hash, "application/pdf") };
      return { data, images, ...pdf, css: cssFor(data, env) };
    });
  } finally {
    await connection.close();
  }
}

/**
 * Removes the files of ours that the release no longer has, and names what is not ours.
 */
async function sweep(folder: string, own: RegExp, keep: ReadonlySet<string>) {
  const removed: string[] = [];
  const strangers: string[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (keep.has(entry.name)) continue;
    const path = join(folder, entry.name);
    if (entry.isDirectory() || !own.test(entry.name)) strangers.push(path);
    else {
      await rm(path);
      removed.push(path);
    }
  }
  return { removed, strangers };
}

async function write(app: string, source: Source, release: Release, env: Env): Promise<Written> {
  const paths = sitePaths(app);
  await mkdir(paths.folder, { recursive: true });
  await mkdir(paths.media, { recursive: true });
  for (const [name, bytes] of release.images) await writeWhole(join(paths.media, name), bytes);

  const removed: string[] = [];
  if (release.pdf) await writeWhole(paths.resume, release.pdf);
  const publicFolder = join(app, "public");
  for (const name of await readdir(publicFolder)) {
    const stale = name === "resume.pdf" && !release.pdf;
    if (!stale && !OWN_RESUME_LEFTOVERS.test(name)) continue;
    await rm(join(publicFolder, name));
    removed.push(join(publicFolder, name));
  }

  await writeWhole(paths.accent, release.css);
  await writeWhole(paths.data, encodeSite(release.data));

  const media = await sweep(paths.media, OWN_IMAGES, new Set(release.images.keys()));
  const kept = new Set(["site.json", "accent.css"]);
  if (await writeCertificate(app, env)) kept.add(basename(CERTIFICATE));
  const folder = await sweep(paths.folder, OWN_DATA, kept);
  const named = (all: readonly string[]) => all.map((path) => relative(app, path)).sort();
  return {
    source,
    release: release.data.release,
    images: release.images.size,
    resume: release.pdf !== undefined,
    removed: named([...removed, ...media.removed, ...folder.removed]),
    strangers: named([...media.strangers, ...folder.strangers]),
  };
}

/**
 * Writes everything the build reads from the source that MYBLOG_SITE names.
 */
export async function buildSiteData(options: Options): Promise<Written> {
  const { app, env } = options;
  const source = chooseSource(env);
  await writeCertificate(app, env);
  if (source === "empty") return write(app, source, nothing(env), env);
  if (source === "live") return write(app, source, await readRelease(options), env);
  const { FixtureError, withFixtureSite } = await import("../../../scripts/scratch-db");
  try {
    return await withFixtureSite(env, async (reader) =>
      write(app, source, await readRelease({ ...options, env: reader }), env),
    );
  } catch (error) {
    if (error instanceof FixtureError) throw new SiteStepError(error.message);
    throw error;
  }
}

/**
 * One sentence for a failure. A driver or address error can carry a host, so only its code is
 * repeated.
 */
export function explain(error: unknown): string {
  if (
    error instanceof SiteStepError ||
    error instanceof CertificateError ||
    error instanceof UnreadableItem ||
    error instanceof assert.AssertionError
  ) {
    return error.message.split("\n", 1)[0] as string;
  }
  if (error instanceof DatabaseUrlError) {
    return "DATABASE_URL_WEB_READER is not a usable database address.";
  }
  const code = (error as { code?: unknown } | null)?.code;
  const named = typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code) ? ` (${code})` : "";
  return `The site data step could not finish${named}.`;
}

if (import.meta.main) {
  try {
    const done = await buildSiteData({ app: process.cwd(), env: process.env });
    const from = done.release === null ? "no release" : `release ${done.release}`;
    console.log(
      `site-data: ${done.source}, ${from}, ${done.images} images, ${done.resume ? "a" : "no"} résumé PDF`,
    );
    for (const path of done.removed) console.log(`site-data: removed ${path}`);
    for (const path of done.strangers) console.log(`site-data: left alone ${path}`);
  } catch (error) {
    console.error(explain(error));
    process.exit(1);
  }
}
