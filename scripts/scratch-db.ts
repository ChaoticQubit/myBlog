import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { mediaRows } from "../fixtures/media";
import { projectRows } from "../fixtures/projects";
import { samplePdf } from "../fixtures/resume-pdf";
import { connect, type Env, type Role } from "../packages/db/src/client";
import { isLocalHost } from "../packages/db/src/tls";
import { diff } from "../packages/site/src/diff";
import { DEFAULT_FEATURES } from "../packages/site/src/features";
import { readLive } from "../packages/site/src/live";
import { release } from "../packages/site/src/release";
import {
  DEFAULT_SITE_DESIGN,
  DEFAULT_SITE_IDENTITY,
  SITE_KEYS,
} from "../packages/site/src/settings";
import { readWorking } from "../packages/site/src/working";
import { connectionEnv, hostOf, migrate, realRun } from "./db";
import { runImport } from "./import-content";

export class FixtureError extends Error {}

export type Scratch = {
  readonly urlFor: (role?: Role) => string;
  readonly drop: () => void;
};

const NAME = /^[a-z][a-z0-9_]{0,62}$/;
const PASSWORDS = {
  web_reader: "WEB_READER_PASSWORD",
  indexer: "INDEXER_PASSWORD",
  owner_admin: "OWNER_ADMIN_PASSWORD",
} as const;

/**
 * A new, migrated database of this name on the local server, replacing any of the same name.
 * `urlFor` without a role gives the server's superuser.
 */
export function createScratchDatabase(
  name: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Scratch {
  assert.match(name, NAME, "a scratch database name is lower case letters, digits and underscores");
  const need = (key: string): string => {
    const value = env[key] ?? "";
    assert.notEqual(
      value,
      "",
      `${key} is not set; run this in the dev container with the stack up`,
    );
    return value;
  };
  const admin = need("DATABASE_URL_LOCAL");
  assert.ok(isLocalHost(hostOf(admin)), "a scratch database is made on a local server only");
  const passwords = Object.fromEntries(Object.values(PASSWORDS).map((key) => [key, need(key)]));

  const urlFor = (role?: Role): string => {
    const url = new URL(admin);
    if (role !== undefined) {
      url.username = role;
      url.password = need(PASSWORDS[role]);
    }
    url.pathname = `/${name}`;
    return url.toString();
  };
  const psql = (statement: string): void => {
    const result = realRun("psql", ["-X", "-At", "-v", "ON_ERROR_STOP=1", "-c", statement], {
      env: connectionEnv(admin, "postgres"),
    });
    assert.ok(result.status === 0, "psql could not run its statement on the local database");
  };
  const drop = () => psql(`drop database if exists ${name} with (force)`);

  drop();
  psql(`create database ${name}`);
  migrate(
    {
      run: realRun,
      env: { DATABASE_URL_LOCAL: urlFor(), ...passwords },
      dotenv: () => ({}),
      now: () => new Date(),
      root: join(import.meta.dir, ".."),
      log: () => {},
    },
    "local",
    "packages/db/migrations",
  );
  return { urlFor, drop };
}

const FIXTURES = join(import.meta.dir, "..", "fixtures");
const IMAGE_ID = "00000000-0000-4000-8000-000000000001";
const IMAGE_ARTICLE = "where-does-an-agent-wake-up";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const CONTACTS = [
  { kind: "email", label: "Sample mail", url: "mailto:sample@example.invalid" },
  { kind: "github", label: "Sample code", url: "https://example.com/sample-person" },
];

const hashOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const FIXTURE_IDENTITY = {
  ...DEFAULT_SITE_IDENTITY,
  name: "armansinghal.com",
  origin: "https://armansinghal.com",
  chatOpener: "Sample first line, set in the fixture settings.",
};

/**
 * Fills a migrated scratch database with fixtures/ and releases it, the way the owner would.
 */
export async function seedFixtureSite(scratch: Scratch): Promise<void> {
  const env = { DATABASE_URL_OWNER_ADMIN: scratch.urlFor("owner_admin") };
  const owner = connect("owner_admin", env);
  try {
    const { sql } = owner;
    for (const [index, row] of projectRows.entries()) {
      if (row.hidden || row.withdrawn || row.observedVisibility !== "public") continue;
      const name = row.repositoryName ?? row.slug;
      const [repository] = await sql<{ id: string }[]>`
        insert into repositories (github_id, owner, name, full_name, html_url, observed_visibility)
        values (${index + 1}, 'example', ${name}, ${`example/${name}`},
          ${`https://github.com/example/${name}`}, 'public')
        returning id::text as id`;
      await sql`insert into projects (slug, repository_id, title_override, summary_override,
          description, public_status, position, featured, demo_url, links, hidden)
        values (${row.slug}, ${repository?.id ?? null}::bigint, ${row.titleOverride ?? name},
          ${row.summary}, ${row.description}, ${row.publicStatus}, ${row.position},
          ${row.featured}, ${row.demoUrl}, ${JSON.stringify(row.links)}::text::jsonb, false)`;
    }
    await runImport({ from: FIXTURES, write: true, env, log: () => {} });

    for (const [key, value] of [
      [SITE_KEYS.identity, FIXTURE_IDENTITY],
      [SITE_KEYS.design, DEFAULT_SITE_DESIGN],
      [SITE_KEYS.features, { ...DEFAULT_FEATURES, chat: true, unfinished: true }],
    ] as const) {
      await sql`insert into settings (key, value, public)
        values (${key}, ${JSON.stringify(value)}::text::jsonb, true)`;
    }
    for (const row of mediaRows) {
      const url = row.url?.startsWith("https://") ? row.url : null;
      await sql`insert into media_entries (kind, title, creator, url, note, started_on,
          finished_on, position, private)
        values (${row.kind}, ${row.title}, ${row.creator}, ${url}, ${row.note},
          ${row.startedOn}, ${row.finishedOn}, ${row.position}, ${row.private})`;
    }
    for (const [position, { kind, label, url }] of CONTACTS.entries()) {
      await sql`insert into contact_links (kind, label, url, position, public)
        values (${kind}, ${label}, ${url}, ${position}, true)`;
    }

    const pdf = Buffer.from(await samplePdf());
    await sql`insert into blobs (hash, mime, bytes)
      values (${hashOf(pdf)}, 'application/pdf', ${pdf}), (${hashOf(PNG)}, 'image/png', ${PNG})`;
    await sql`insert into resume_pdfs
        (filename, content, pages, sanitized, approved_at, activated_at, active)
      values ('sample.pdf', ${pdf}, 1, true, now(), now(), true)`;
    await sql`insert into media_assets (id, name, alt) values (${IMAGE_ID}, 'sample', 'Sample dot')`;
    await sql`insert into media_variants (asset_id, width, height, blob_hash)
      values (${IMAGE_ID}, 1, 1, ${hashOf(PNG)})`;
    const block = {
      id: "fixture-image",
      type: "image",
      assetId: IMAGE_ID,
      alt: "Sample dot",
      size: "text",
    };
    const placed = await sql`update articles set social_asset_id = ${IMAGE_ID},
      body = jsonb_set(body, '{blocks}', (body -> 'blocks') || ${JSON.stringify([block])}::text::jsonb)
      where slug = ${IMAGE_ARTICLE}`;
    if (placed.count !== 1) throw new FixtureError(`fixtures have no article ${IMAGE_ARTICLE}`);

    const working = await readWorking(owner);
    const [problem] = working.problems;
    if (problem)
      throw new FixtureError(`fixtures cannot be released: ${problem.title} ${problem.reason}`);
    const changes = diff(working.snapshots, await readLive(owner), working.problems);
    const released = await release(owner, changes, null);
    if (!released.ok) throw new FixtureError(`the fixture release was refused: ${released.reason}`);
  } finally {
    await owner.close();
  }
}

/**
 * Gives `work` the reader address of a fixture release that lasts only as long as it runs.
 */
export async function withFixtureSite<T>(env: Env, work: (reader: Env) => Promise<T>): Promise<T> {
  const scratch = createScratchDatabase(`site_fixtures_${randomBytes(6).toString("hex")}`, env);
  try {
    await seedFixtureSite(scratch);
    return await work({ ...env, DATABASE_URL_WEB_READER: scratch.urlFor("web_reader") });
  } finally {
    scratch.drop();
  }
}
