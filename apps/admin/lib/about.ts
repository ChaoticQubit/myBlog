import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { type EditorJson, fromEditor, toEditor } from "@myblog/blocks/editor";
import type { Doc } from "@myblog/blocks/model";
import { parseDoc } from "@myblog/blocks/parse";
import type { Connection } from "@myblog/db/client";
import { isOn } from "@myblog/site/features";
import { CONTACT_KINDS, RESUME_KINDS } from "@myblog/site/kinds";
import { parseItem } from "@myblog/site/parse";
import { parseSiteFeatures, SITE_KEYS } from "@myblog/site/settings";
import type {
  AboutData,
  AboutRequest,
  ContactRow,
  EntryRow,
  LinkRow,
  ResumeFile,
} from "@myblog/ui/admin/AboutScreen";
import type { Problem } from "@myblog/ui/admin/useSave";
import { type ActionDeps, action, type Parsed, type SaveOutcome, type Tx } from "./action.ts";
import { type Database, withDatabase } from "./database.ts";
import { listVersions } from "./resume-store.ts";

const ABOUT_LOCK = 726_951_302;
const MAX_REQUEST_BYTES = 3 * 1024 * 1024;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_LINKS = 10;
const MAX_CONTACTS = 20;
const MAX_ENTRIES = 100;
const MAX_EVIDENCE = 50;
const KEY = /^[A-Za-z0-9-]{1,40}$/;
const ROW_ID = /^[0-9a-f-]{1,36}$/;
const EMAIL = /^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const CONTACT_URL = /^(https:\/\/|mailto:)\S+$/u;
const EMPTY_DOC = { version: 1 as const, blocks: [] };
const UNREADABLE = "The changes could not be read. Reload the page and try again.";
const NAME_FIRST = "Write your name first, at the top of this page. Then this can be saved.";

const WORDS = {
  name: "Write your name, on one line of up to 100 characters.",
  shortBio: "Keep this to 300 characters.",
  longBio: "Keep the introduction to 4,000 characters.",
  linkLabel: "Write the words to show, up to 100 characters.",
  linkUrl: "A link must start with https://.",
  contactUrl: "Start with https:// or mailto:, with no spaces, up to 500 characters.",
  email: "Write an email address like name@site.example.",
  title: "Give this entry a title, on one line of up to 2,000 characters.",
  organization: "Keep this to one line of up to 2,000 characters.",
  start: "Write a year, a month or a day: 2024, 2024-06 or 2024-06-30.",
  end: "Write present, a year, a month or a day: 2024, 2024-06 or 2024-06-30.",
  description: "Keep the description to 2,000 characters.",
  evidenceLabel: "Write the words to show, up to 2,000 characters.",
  evidenceUrl: "A link must start with https://, or with / for a page of your site.",
} as const;

type Write = Exclude<AboutRequest, { part: "text" }> | { part: "text"; content: unknown; doc: Doc };

const sorted = (_key: string, value: unknown) =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
    : value;

const hashOf = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value, sorted)).digest("hex");

const text = (value: unknown): string | null =>
  typeof value === "string" ? value.replace(/\r\n/g, "\n") : null;

const blank = (...values: string[]) => values.every((value) => value.trim() === "");

type Handle = { label: string; url: string };
type ProfileRow = {
  name: string;
  shortBio: string | null;
  longBio: string | null;
  handles: Handle[];
  body: unknown;
};
type Stored<Row> = Omit<Row, "key">;

async function readProfile(sql: Tx): Promise<ProfileRow | undefined> {
  const [row] = await sql<ProfileRow[]>`
    select name, short_bio as "shortBio", long_bio as "longBio", handles, body from profile
    for update`;
  return row;
}

const whoOf = (row: ProfileRow | undefined) => ({
  name: row?.name ?? "",
  shortBio: row?.shortBio ?? "",
});
const introOf = (row: ProfileRow | undefined) => ({ longBio: row?.longBio ?? "" });
const linksOf = (row: ProfileRow | undefined) =>
  (row?.handles ?? []).map(({ label, url }) => ({ label, url }));
const bodyOf = (row: ProfileRow | undefined) => row?.body ?? EMPTY_DOC;

async function readContacts(sql: Tx): Promise<Stored<ContactRow>[]> {
  const rows = await sql<Stored<ContactRow>[]>`
    select id::text as id, kind, label, url, public from contact_links
    order by position, contact_links.id`;
  return [...rows];
}

type EntryStored = Omit<Stored<EntryRow>, "evidence"> & {
  evidence: { label: string; href: string }[];
};

async function readEntries(sql: Tx): Promise<EntryStored[]> {
  const rows = await sql<EntryStored[]>`
    select id::text as id, kind, title, coalesce(organization, '') as organization,
      coalesce(start_date, '') as start, coalesce(end_date, '') as "end",
      coalesce(description, '') as description, evidence
    from resume_entries order by position, resume_entries.id`;
  return [...rows];
}

/** The stored résumé files, newest first, as the screen lists them. */
export async function resumeFiles(sql: Connection["sql"]): Promise<ResumeFile[]> {
  const files = await listVersions(sql);
  return files.map((file) => ({
    id: file.id,
    filename: file.filename,
    pages: file.pages,
    sizeBytes: file.sizeBytes,
    uploadedAt: file.uploadedAt,
    active: file.active,
    used: file.activatedAt !== null,
    checked: file.sanitized && file.pages !== null,
  }));
}

const keyed = <Row extends { id: string | null }>(rows: readonly Row[]) =>
  rows.map((row) => ({ ...row, key: String(row.id) }));

function editable(doc: Doc): EditorJson {
  const json = toEditor(doc, new Map());
  return json.content.length > 0 ? json : { type: "doc", content: [{ type: "paragraph" }] };
}

/**
 * Everything the About you screen shows, each part with a version of only what that part owns.
 * A part saved in one tab therefore never makes another part look changed.
 */
export function readAbout(database: Database = withDatabase): Promise<AboutData> {
  return database(async (connection) => {
    assert(connection.role === "owner_admin", "About you is read as owner_admin");
    const sql = connection.sql as unknown as Tx;
    const [row] = await connection.sql<ProfileRow[]>`
      select name, short_bio as "shortBio", long_bio as "longBio", handles, body from profile`;
    const [contacts, entries, files, features] = await Promise.all([
      readContacts(sql),
      readEntries(sql),
      resumeFiles(connection.sql),
      connection.sql<{ value: unknown }[]>`
        select value from settings where key = ${SITE_KEYS.features}`,
    ]);
    const body = parseDoc(bodyOf(row));
    const parsed = parseSiteFeatures(features[0]?.value);
    return {
      who: { ...whoOf(row), version: hashOf(whoOf(row)) },
      intro: { ...introOf(row), version: hashOf(introOf(row)) },
      links: {
        rows: linksOf(row).map((link, at) => ({ ...link, key: `h${at}` })),
        version: hashOf(linksOf(row)),
      },
      text: {
        content: body.ok ? editable(body.doc) : null,
        version: hashOf(bodyOf(row)),
      },
      contacts: { rows: keyed(contacts), version: hashOf(contacts) },
      entries: {
        rows: keyed(entries).map((entry) => ({
          ...entry,
          evidence: entry.evidence.map((proof, at) => ({
            key: `${entry.id}-${at}`,
            label: proof.label,
            href: proof.href,
          })),
        })),
        version: hashOf(entries),
      },
      files,
      resumeOff: parsed.ok && !isOn(parsed.data, "resume"),
    };
  });
}

function readerProblems(kind: "profile" | "contact" | "resume", value: unknown): string[] {
  const read = parseItem(kind, value);
  return read.ok ? [] : read.problems.map((problem) => problem.path);
}

const profileCandidate = (over: object) => ({
  name: "Name",
  handles: [],
  body: EMPTY_DOC,
  ...over,
});

function rowsOf<Row>(
  value: unknown,
  limit: number,
  read: (raw: Record<string, unknown>) => Row | null,
): Row[] | null {
  if (!Array.isArray(value) || value.length > limit * 2) return null;
  const rows = value.map((raw) =>
    typeof raw === "object" && raw !== null && KEY.test(String((raw as { key?: unknown }).key))
      ? read(raw as Record<string, unknown>)
      : null,
  );
  return rows.some((row) => row === null) ? null : (rows as Row[]);
}

function strings<Name extends string>(
  raw: Record<string, unknown>,
  names: readonly Name[],
): Record<Name, string> | null {
  const read = names.map((name) => [name, text(raw[name])] as const);
  return read.some(([, value]) => value === null)
    ? null
    : (Object.fromEntries(read) as Record<Name, string>);
}

const rowId = (value: unknown): string | null | undefined =>
  value === null ? null : typeof value === "string" && ROW_ID.test(value) ? value : undefined;

function linkRow(raw: Record<string, unknown>): LinkRow | null {
  const read = strings(raw, ["key", "label", "url"]);
  return read && { key: read.key, label: read.label.trim(), url: read.url.trim() };
}

function contactRow(raw: Record<string, unknown>): ContactRow | null {
  const link = linkRow(raw);
  const id = rowId(raw.id);
  const kind = CONTACT_KINDS.find((each) => each === raw.kind);
  if (!link || id === undefined || !kind || typeof raw.public !== "boolean") return null;
  return { ...link, id, kind, public: raw.public };
}

function entryRow(raw: Record<string, unknown>): EntryRow | null {
  const read = strings(raw, ["key", "title", "organization", "start", "end", "description"]);
  const id = rowId(raw.id);
  const kind = RESUME_KINDS.find((each) => each === raw.kind);
  const evidence = rowsOf(raw.evidence, MAX_EVIDENCE, (proof) => {
    const fields = strings(proof, ["key", "label", "href"]);
    return fields && { key: fields.key, label: fields.label.trim(), href: fields.href.trim() };
  });
  if (!read || id === undefined || !kind || !evidence) return null;
  return {
    key: read.key,
    id,
    kind,
    title: read.title.trim(),
    organization: read.organization.trim(),
    start: read.start.trim(),
    end: read.end.trim(),
    description: read.description,
    evidence: evidence.filter((proof) => !blank(proof.label, proof.href)),
  };
}

const refused = (path: string, reason: string): Parsed<never> => ({
  ok: false,
  problems: [{ path, reason }],
});

const settle = <T>(data: T, problems: Problem[]): Parsed<T> =>
  problems.length > 0 ? { ok: false, problems } : { ok: true, data };

const tooMany = (limit: number, what: string): Parsed<never> =>
  refused("", `You can have at most ${limit} ${what}. Remove one and it will be saved.`);

function parseWho(sent: Record<string, unknown>): Parsed<Write> {
  const read = strings(sent, ["name", "shortBio"]);
  if (!read) return refused("", UNREADABLE);
  const name = read.name.trim();
  const shortBio = read.shortBio.trim();
  const bad = readerProblems(
    "profile",
    profileCandidate({ name, ...(shortBio ? { shortBio } : {}) }),
  );
  const problems = (["name", "shortBio"] as const)
    .filter((field) => bad.includes(field))
    .map((path) => ({ path, reason: WORDS[path] }));
  return settle({ part: "who", name, shortBio }, problems);
}

function parseIntro(sent: Record<string, unknown>): Parsed<Write> {
  const read = text(sent.longBio);
  if (read === null) return refused("", UNREADABLE);
  const longBio = read.trim() === "" ? "" : read;
  const bad = readerProblems("profile", profileCandidate(longBio ? { longBio } : {}));
  return settle(
    { part: "intro", longBio },
    bad.length > 0 ? [{ path: "longBio", reason: WORDS.longBio }] : [],
  );
}

function parseLinks(sent: Record<string, unknown>): Parsed<Write> {
  const all = rowsOf(sent.rows, MAX_LINKS, linkRow);
  if (!all) return refused("", UNREADABLE);
  const rows = all.filter((row) => !blank(row.label, row.url));
  if (rows.length > MAX_LINKS) return tooMany(MAX_LINKS, "links");
  const problems = rows.flatMap((row) => {
    const bad = readerProblems(
      "profile",
      profileCandidate({ handles: [{ label: row.label, url: row.url }] }),
    );
    return [
      ...(bad.includes("handles[0].label")
        ? [{ path: `${row.key}.label`, reason: WORDS.linkLabel }]
        : []),
      ...(bad.includes("handles[0].url")
        ? [{ path: `${row.key}.url`, reason: WORDS.linkUrl }]
        : []),
    ];
  });
  return settle({ part: "links", rows }, problems);
}

function contactProblems(row: ContactRow): Problem[] {
  const bad = readerProblems("contact", {
    kind: row.kind,
    label: row.label,
    url: row.url,
    order: 0,
  });
  const email = row.kind === "email" && row.url.startsWith("mailto:");
  const badUrl = bad.includes("url") || row.url.length > 500 || !CONTACT_URL.test(row.url);
  return [
    ...(badUrl || (email && !EMAIL.test(row.url))
      ? [{ path: `${row.key}.url`, reason: email ? WORDS.email : WORDS.contactUrl }]
      : []),
    ...(bad.includes("label") ? [{ path: `${row.key}.label`, reason: WORDS.linkLabel }] : []),
  ];
}

function parseContacts(sent: Record<string, unknown>): Parsed<Write> {
  const all = rowsOf(sent.rows, MAX_CONTACTS, contactRow);
  if (!all) return refused("", UNREADABLE);
  const rows = all.filter((row) => !blank(row.label, row.url));
  if (rows.length > MAX_CONTACTS) return tooMany(MAX_CONTACTS, "ways to contact you");
  return settle({ part: "contacts", rows }, rows.flatMap(contactProblems));
}

function parseEntries(sent: Record<string, unknown>): Parsed<Write> {
  const all = rowsOf(sent.rows, MAX_ENTRIES, entryRow);
  if (!all) return refused("", UNREADABLE);
  const rows = all.filter(
    (row) =>
      row.evidence.length > 0 ||
      !blank(row.title, row.organization, row.start, row.end, row.description),
  );
  if (rows.length > MAX_ENTRIES) return tooMany(MAX_ENTRIES, "résumé entries");
  return { ok: true, data: { part: "entries", rows } };
}

function parseText(sent: Record<string, unknown>): Parsed<Write> {
  const read = fromEditor(sent.content);
  if (!read.ok) {
    return refused("text", "This text holds something that cannot be saved. Undo the last change.");
  }
  if (read.notes.size > 0) {
    return refused("text", "Footnotes only work in essays. Remove the footnote and it will save.");
  }
  if (Buffer.byteLength(JSON.stringify(read.doc)) > MAX_TEXT_BYTES * 0.9) {
    return refused("text", "This text is too long to save. Make it shorter.");
  }
  return { ok: true, data: { part: "text", content: sent.content, doc: read.doc } };
}

const PARSERS = {
  who: parseWho,
  intro: parseIntro,
  links: parseLinks,
  text: parseText,
  contacts: parseContacts,
  entries: parseEntries,
} as const;

/** What one card of the screen sends: the part it owns, checked by the public site's own reader. */
export function parseAboutRequest(value: unknown): Parsed<Write> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return refused("", UNREADABLE);
  }
  const sent = value as Record<string, unknown>;
  const part = sent.part;
  if (typeof part !== "string" || !Object.hasOwn(PARSERS, part)) return refused("", UNREADABLE);
  return PARSERS[part as keyof typeof PARSERS](sent);
}

type Ids = { ids: Record<string, string> };
type Outcome = SaveOutcome<Ids>;
type ProfileRequest = Extract<Write, { part: "who" | "intro" | "links" | "text" }>;

const saved = (version: string, ids: Record<string, string> = {}): Outcome => ({
  status: "saved",
  version,
  value: { ids },
});

const nameFirst = (): Outcome => ({
  status: "invalid",
  problems: [{ path: "", reason: NAME_FIRST }],
});

const ownedBy = (part: ProfileRequest["part"], row: ProfileRow | undefined): unknown =>
  ({ who: whoOf, intro: introOf, links: linksOf, text: bodyOf })[part](row);

async function writeProfile(tx: Tx, request: ProfileRequest, version: string): Promise<Outcome> {
  const row = await readProfile(tx);
  const current = hashOf(ownedBy(request.part, row));
  if (version !== current) return { status: "conflict", version: current };
  if (request.part === "who") {
    const shortBio = request.shortBio || null;
    if (row) await tx`update profile set name = ${request.name}, short_bio = ${shortBio}`;
    else await tx`insert into profile (name, short_bio) values (${request.name}, ${shortBio})`;
  } else if (!row) {
    const nothing =
      request.part === "intro"
        ? request.longBio === ""
        : request.part === "links"
          ? request.rows.length === 0
          : request.doc.blocks.length === 0;
    return nothing ? saved(current) : nameFirst();
  } else if (request.part === "intro") {
    await tx`update profile set long_bio = ${request.longBio || null}`;
  } else if (request.part === "links") {
    const handles = request.rows.map(({ label, url }) => ({ label, url }));
    await tx`update profile set handles = ${JSON.stringify(handles)}::text::jsonb`;
  } else {
    await tx`update profile set body = ${JSON.stringify(request.doc)}::text::jsonb`;
  }
  return saved(hashOf(ownedBy(request.part, await readProfile(tx))));
}

async function writeContacts(tx: Tx, rows: ContactRow[], version: string): Promise<Outcome> {
  const current = await readContacts(tx);
  if (version !== hashOf(current)) return { status: "conflict", version: hashOf(current) };
  const known = new Set(current.map((row) => row.id));
  const ids: Record<string, string> = {};
  for (const [position, row] of rows.entries()) {
    if (row.id !== null && known.has(row.id)) {
      await tx`update contact_links set kind = ${row.kind}, label = ${row.label}, url = ${row.url},
          public = ${row.public}, position = ${position}
        where id = ${row.id} and (kind, label, url, public, position)
          is distinct from (${row.kind}, ${row.label}, ${row.url}, ${row.public}::boolean,
            ${position}::integer)`;
      ids[row.key] = row.id;
    } else {
      const [made] = await tx<{ id: string }[]>`insert into contact_links
          (kind, label, url, public, position)
        values (${row.kind}, ${row.label}, ${row.url}, ${row.public}, ${position})
        returning id::text as id`;
      ids[row.key] = made!.id;
    }
  }
  const kept = new Set(Object.values(ids));
  for (const id of known) {
    if (id !== null && !kept.has(id)) await tx`delete from contact_links where id = ${id}`;
  }
  return saved(hashOf(await readContacts(tx)), ids);
}

const SECURE = /^(https:\/\/|\/(?!\/))/u;

function entryProblems(row: EntryRow, known: ReadonlySet<string>): Problem[] {
  const proofs = row.evidence.map(({ label, href }) => ({ label, href }));
  const bad = readerProblems("resume", {
    kind: row.kind,
    title: row.title,
    evidence: proofs,
    order: 0,
    updatedOn: "2000-01-01",
    ...(row.organization ? { organization: row.organization } : {}),
    ...(row.start ? { start: row.start } : {}),
    ...(row.end ? { end: row.end } : {}),
    ...(row.description.trim() ? { description: row.description } : {}),
  });
  const fields = ["title", "organization", "start", "end", "description"] as const;
  return [
    ...fields
      .filter((field) => bad.includes(field))
      .map((field) => ({ path: `${row.key}.${field}`, reason: WORDS[field] })),
    ...row.evidence.flatMap((proof, at) => {
      const where = `${row.key}.evidence.${proof.key}`;
      const insecure = !known.has(proof.href) && !SECURE.test(proof.href);
      return [
        ...(bad.includes(`evidence[${at}].label`)
          ? [{ path: `${where}.label`, reason: WORDS.evidenceLabel }]
          : []),
        ...(insecure || bad.includes(`evidence[${at}].href`)
          ? [{ path: `${where}.href`, reason: WORDS.evidenceUrl }]
          : []),
      ];
    }),
  ];
}

async function writeEntries(tx: Tx, rows: EntryRow[], version: string): Promise<Outcome> {
  const current = await readEntries(tx);
  if (version !== hashOf(current)) return { status: "conflict", version: hashOf(current) };
  const stored = new Set(current.flatMap((row) => row.evidence.map((proof) => proof.href)));
  const problems = rows.flatMap((row) => entryProblems(row, stored));
  if (problems.length > 0) return { status: "invalid", problems };
  const known = new Set(current.map((row) => row.id));
  const ids: Record<string, string> = {};
  for (const [position, row] of rows.entries()) {
    const organization = row.organization || null;
    const start = row.start || null;
    const end = row.end || null;
    const description = row.description.trim() ? row.description : null;
    const evidence = JSON.stringify(row.evidence.map(({ label, href }) => ({ label, href })));
    if (row.id !== null && known.has(row.id)) {
      await tx`update resume_entries set kind = ${row.kind}, title = ${row.title},
          organization = ${organization}, start_date = ${start}, end_date = ${end},
          description = ${description}, evidence = ${evidence}::text::jsonb, position = ${position}
        where id = ${row.id} and (kind, title, organization, start_date, end_date, description,
          evidence, position) is distinct from (${row.kind}, ${row.title}, ${organization}::text,
          ${start}::text, ${end}::text, ${description}::text, ${evidence}::text::jsonb,
          ${position}::integer)`;
      ids[row.key] = row.id;
    } else {
      const [made] = await tx<{ id: string }[]>`insert into resume_entries
          (kind, title, organization, start_date, end_date, description, evidence, position)
        values (${row.kind}, ${row.title}, ${organization}, ${start}, ${end}, ${description},
          ${evidence}::text::jsonb, ${position})
        returning id::text as id`;
      ids[row.key] = made!.id;
    }
  }
  const kept = new Set(Object.values(ids));
  for (const id of known) {
    if (id !== null && !kept.has(id)) await tx`delete from resume_entries where id = ${id}`;
  }
  return saved(hashOf(await readEntries(tx)), ids);
}

async function store(tx: Tx, request: Write, version: string | null): Promise<Outcome> {
  if (version === null) return { status: "invalid", problems: [{ path: "", reason: UNREADABLE }] };
  await tx`select pg_advisory_xact_lock(${ABOUT_LOCK})`;
  const outcome =
    request.part === "contacts"
      ? await writeContacts(tx, request.rows, version)
      : request.part === "entries"
        ? await writeEntries(tx, request.rows, version)
        : await writeProfile(tx, request, version);
  if (outcome.status === "saved" && outcome.version !== version) {
    await tx`insert into audit_events (action, subject_type, subject_id, detail)
      values ('about.save', 'about', ${request.part}, '{}'::jsonb)`;
  }
  return outcome;
}

/** The one save handler of the About you screen. */
export function aboutRoute(deps: ActionDeps = {}): (request: Request) => Promise<Response> {
  return action<Write, Ids>(
    { parse: parseAboutRequest, save: store, maxBytes: MAX_REQUEST_BYTES },
    deps,
  );
}
