import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { closeAll, connect } from "../../../packages/db/src/client";
import { diff } from "../../../packages/site/src/diff";
import { FEATURE_IDS, parseFeatures } from "../../../packages/site/src/features";
import { readLive } from "../../../packages/site/src/live";
import { release } from "../../../packages/site/src/release";
import { SITE_KEYS } from "../../../packages/site/src/settings";
import { readWorking } from "../../../packages/site/src/working";
import { createScratchDatabase, seedFixtureSite } from "../../../scripts/scratch-db";
import { MARK, PRIVATE } from "./marks";

const NAME = "feature_gates";
const urlOf = (role: "owner_admin" | "web_reader") => {
  const url = new URL(process.env.DATABASE_URL_LOCAL ?? "");
  url.username = role;
  url.password =
    process.env[role === "web_reader" ? "WEB_READER_PASSWORD" : "OWNER_ADMIN_PASSWORD"] ?? "";
  url.pathname = `/${NAME}`;
  return url.toString();
};

const owner = () => connect("owner_admin", { DATABASE_URL_OWNER_ADMIN: urlOf("owner_admin") });

const BODY = JSON.stringify({ version: 1, blocks: [] });

/** A filled site: every feature's content carries its mark, and private content carries one too. */
async function create(): Promise<void> {
  await seedFixtureSite(createScratchDatabase(NAME));
  const { sql } = owner();
  await sql`update articles set summary = summary || ${` ${MARK.writing}`},
    session_book = ${MARK.session} where state = 'ready'`;
  await sql`update notes_unfinished set question = question || ${` ${MARK.unfinished}`}
    where published`;
  await sql`update projects set summary_override = summary_override || ${` ${MARK.projects}`}
    where not hidden`;
  await sql`update media_entries set title = title || ${` ${MARK.shelf}`} where not private`;
  await sql`update resume_entries set title = title || ${` ${MARK.resume}`}`;
  await sql`update contact_links set label = label || ${` ${MARK.contact}`} where public`;
  await sql`insert into persona_facts (label, body, audience, approved_at)
    values ('Sample fact', ${`${MARK.chat} walnut ledger`}, 'public', now())`;

  await sql`insert into articles (slug, title, summary, state, body)
    values ('gate-draft', ${PRIVATE}, ${PRIVATE}, 'draft', ${BODY}::text::jsonb)`;
  await sql`insert into articles (slug, title, summary, state, published_on, body)
    values ('gate-withdrawn', ${PRIVATE}, ${PRIVATE}, 'withdrawn', '2026-01-02', ${BODY}::text::jsonb)`;
  await sql`insert into notes_unfinished (slug, title, question, status, last_touched, published,
      body)
    values ('gate-hidden', ${PRIVATE}, ${PRIVATE}, 'paused', '2026-01-02', false,
      ${BODY}::text::jsonb)`;
  await sql`insert into projects (slug, title_override, summary_override, hidden)
    values ('gate-hidden', ${PRIVATE}, ${PRIVATE}, true)`;
  await sql`insert into media_entries (kind, title, private) values ('book', ${PRIVATE}, true)`;
  await sql`insert into contact_links (kind, label, url, public)
    values ('web', ${PRIVATE}, 'https://example.com/gate', false)`;
  await sql`insert into persona_facts (label, body, audience, approved_at)
    values (${PRIVATE}, ${`${PRIVATE} walnut ledger`}, 'private', now())`;
  await sql`insert into persona_versions (voice, boundaries, published)
    values (${PRIVATE}, ${PRIVATE}, false)`;
  await sql`update settings set value = 'true'::jsonb where key = 'ai_enabled'`;
}

/** Releases the same content with exactly the named features off. */
async function switchOff(off: readonly string[]): Promise<void> {
  const db = owner();
  const features = JSON.stringify(
    parseFeatures(Object.fromEntries(FEATURE_IDS.map((id) => [id, !off.includes(id)]))),
  );
  await db.sql`update settings set value = ${features}::text::jsonb where key = ${SITE_KEYS.features}`;
  const working = await readWorking(db);
  assert.deepEqual(working.problems, [], "the gate site has no problems");
  const changes = diff(working.snapshots, await readLive(db), working.problems);
  if (changes.length === 0) return;
  const released = await release(db, changes, null);
  assert.ok(released.ok, `the release was refused: ${released.ok ? "" : released.reason}`);
}

/** A release the owner's computer has not indexed yet. Only the superuser may delete passages. */
async function unindex(): Promise<void> {
  const url = new URL(process.env.DATABASE_URL_LOCAL ?? "");
  url.pathname = `/${NAME}`;
  execFileSync("psql", ["-X", "-d", url.toString(), "-c", "delete from snapshot_passages"]);
}

const [command = "", argument = "[]"] = process.argv.slice(2);
if (command === "create") await create();
else if (command === "switch") await switchOff(JSON.parse(argument) as string[]);
else if (command === "unindex") await unindex();
else assert.fail(`unknown command ${command}`);
await closeAll();
console.log(urlOf("web_reader"));
