import { randomUUID } from "node:crypto";
import { Lexer, parse as parseYaml } from "yaml";
import type { Warning } from "../packages/blocks/src/from-markdown";
import type { Doc, Inline } from "../packages/blocks/src/model";
import { outline } from "../packages/blocks/src/outline";
import type { Profile } from "../packages/content/src/about";
import {
  calendarDay,
  type EssayFrontMatter,
  FRONT_MATTER,
  MAX_SOURCE_CHARS,
  parseFrontMatter,
} from "../packages/content/src/frontmatter";
import { ContentError } from "../packages/content/src/load";
import type { Resume } from "../packages/content/src/resume";
import { parseUnfinished } from "../packages/content/src/unfinished";
import {
  type Converted,
  citedNotes,
  convert,
  differences,
  inlineFootnotes,
  visibleSource,
  visibleStored,
} from "./import-content-doc";

export type Row = Record<string, unknown>;

export const COLUMNS = {
  articles: [
    "slug",
    "previous_slugs",
    "title",
    "summary",
    "tags",
    "state",
    "published_on",
    "updated_on",
    "body",
    "seo_title",
    "seo_description",
    "social_asset_id",
    "noindex",
    "session_book",
    "session_film",
    "session_game",
    "session_note",
  ],
  article_sources: [
    "key",
    "owner",
    "repo",
    "commit",
    "path",
    "line_start",
    "line_end",
    "label",
    "is_primary",
  ],
  article_notes: ["key", "kind", "text", "source_key", "payload"],
  article_updates: ["key", "on_date", "block_id", "kind", "previous", "current", "reason", "links"],
  notes_unfinished: [
    "slug",
    "title",
    "question",
    "status",
    "last_touched",
    "next_experiment",
    "evidence",
    "project_slug",
    "published",
    "body",
  ],
  profile: ["name", "short_bio", "long_bio", "handles", "body"],
  resume_entries: [
    "kind",
    "title",
    "organization",
    "start_date",
    "end_date",
    "description",
    "evidence",
    "position",
    "updated_at",
  ],
  pages: ["slug", "title", "body"],
} as const;

export type Table = keyof typeof COLUMNS;
export type Part = { readonly table: Table; readonly rows: readonly Row[] };

export type Item = {
  readonly key: string;
  readonly name: string;
  readonly file: string;
  readonly head: Part & { readonly match: Row; readonly order: string };
  readonly children: readonly Part[];
  /**
   * Compares what the database now holds with the source file and names each difference.
   */
  readonly verify: (stored: readonly Part[]) => string[];
};

export type Link = { readonly project: string; readonly article: string; readonly file: string };

export class ImportError extends Error {}

const LINE_BREAK = /\r\n|\r|\n/g;
const RESUME_KEYS = ["name", "updated", "pdf", "entries"];
const ENTRY_KEYS = ["kind", "title", "organization", "start", "end", "description", "evidence"];
const EVIDENCE_KEYS = ["label", "href"];
const orNull = <T>(value: T | undefined): T | null => value ?? null;

export class Notices {
  readonly all: string[] = [];
  add(file: string, message: string): void {
    this.all.push(`${file}: ${message}`);
  }
  markdown(file: string, offset: number, warnings: readonly Warning[]): void {
    for (const { line, message } of warnings) {
      const at = line === 0 ? file : `${file}:${line + offset}`;
      this.all.push(`${at}: ${message.replace(LINE_BREAK, " ")}`);
    }
  }
  day(file: string, field: string, value: string): string {
    const day = calendarDay(value);
    if (!value.endsWith("T00:00:00.000Z")) {
      this.add(file, `${field} has a time of day; only the UTC day ${day} is stored`);
    }
    return day;
  }
}

function lineOffset(raw: string, body: string): number {
  const whole = raw.replace(/^\uFEFF/, "");
  return whole.slice(0, whole.length - body.length).match(LINE_BREAK)?.length ?? 0;
}

function yamlComments(block: string): boolean {
  return [...new Lexer().lex(block)].some((token) => token.startsWith("#"));
}

function frontComments(notices: Notices, file: string, raw: string): void {
  const block = FRONT_MATTER.exec(raw.replace(/^\uFEFF/, ""))?.[1] ?? "";
  if (yamlComments(block)) notices.add(file, "comments in the front matter are not imported");
}

function assetImages(notices: Notices, file: string, doc: Doc): void {
  JSON.stringify(doc, (_key, value) => {
    if (value?.type === "image") {
      notices.add(
        file,
        `an image names asset "${value.assetId}", which the import does not create`,
      );
    }
    return value;
  });
}

const rowsOf = (stored: readonly Part[], table: Table) =>
  stored.find((part) => part.table === table)?.rows ?? [];

function verifyDoc(body: string, doc: unknown, numbered: boolean): string[] {
  return differences(visibleSource(body, numbered), visibleStored(doc as Doc, new Map()));
}

function noteRows(notices: Notices, file: string, front: EssayFrontMatter, read: Converted): Row[] {
  const cited = new Set(citedNotes(read.doc));
  const keys = new Set([...front.notes.map((note) => note.id), ...read.notes.keys()]);
  return [...keys].sort().map((key) => {
    const block = front.notes.find((note) => note.id === key);
    const content = read.notes.get(key);
    const text = content !== undefined && content.length > 0 ? content : null;
    if (!cited.has(key)) {
      notices.add(
        file,
        `note "${key}" is never cited by the body; it is stored, and the article cannot go live until the note is cited or removed`,
      );
    }
    if (cited.has(key) && text === null && block === undefined) {
      notices.add(file, `note "${key}" is cited but has no text`);
    }
    if (block === undefined) {
      return { key, kind: "text", text: content ?? [], source_key: null, payload: {} };
    }
    if (content === undefined) {
      notices.add(file, `note "${key}" has no footnote [^${key}] in the body`);
    }
    if (block.kind === "source") {
      const payload = block.excerpt === undefined ? {} : { excerpt: block.excerpt };
      return { key, kind: "source", text, source_key: block.source, payload };
    }
    const { title, explanation, outputs } = block;
    return {
      key,
      kind: "compare",
      text,
      source_key: null,
      payload: { title, explanation, outputs },
    };
  });
}

export function article(notices: Notices, file: string, raw: string, name: string): [Item, Link[]] {
  const { front, body } = parseFrontMatter(raw, { filename: name });
  const read = convert(
    body,
    front.notes.map((note) => note.id),
  );
  notices.markdown(file, lineOffset(raw, body), read.warnings);
  frontComments(notices, file, raw);
  assetImages(notices, file, read.doc);
  const anchors = new Map([...outline(read.doc).anchors].map(([id, anchor]) => [anchor, id]));
  const updates = front.updates.map((update) => {
    const block = update.section === undefined ? undefined : anchors.get(update.section);
    if (update.section !== undefined && block === undefined) {
      notices.add(
        file,
        `update "${update.id}" names section "${update.section}", which is not a heading; it is stored for the whole article and the section name is not kept`,
      );
    }
    return {
      key: update.id,
      on_date: notices.day(file, `update "${update.id}" date`, update.date),
      block_id: orNull(block),
      kind: update.type,
      previous: update.previous,
      current: update.current,
      reason: update.reason,
      links: update.links,
    };
  });
  const sources = front.session.sources.map((pin) => ({
    key: pin.id,
    owner: pin.owner,
    repo: pin.repo,
    commit: pin.commit,
    path: pin.path,
    line_start: orNull(pin.lines?.start),
    line_end: orNull(pin.lines?.end),
    label: pin.label,
    is_primary: pin.primary,
  }));
  const notes = noteRows(notices, file, front, read);
  const row = {
    id: randomUUID(),
    slug: front.slug,
    previous_slugs: front.previousSlugs,
    title: front.title,
    summary: front.summary,
    tags: front.tags,
    state: front.status === "published" ? "ready" : front.status,
    published_on: front.date === undefined ? null : notices.day(file, "date", front.date),
    updated_on: front.updated === undefined ? null : notices.day(file, "updated", front.updated),
    body: read.doc,
    seo_title: null,
    seo_description: null,
    social_asset_id: null,
    noindex: false,
    session_book: orNull(front.session.book),
    session_film: orNull(front.session.film),
    session_game: orNull(front.session.game),
    session_note: orNull(front.session.note),
  };
  const item: Item = {
    key: `article:${front.slug}`,
    name: `article ${front.slug}`,
    file,
    head: { table: "articles", match: { slug: front.slug }, order: "slug", rows: [row] },
    children: [
      { table: "article_sources", rows: sources },
      { table: "article_notes", rows: notes },
      { table: "article_updates", rows: updates },
    ],
    verify: (stored) => {
      const kept = rowsOf(stored, "article_notes");
      const texts = new Map(
        kept.map((note) => [String(note.key), (note.text ?? []) as readonly Inline[]]),
      );
      const problems = differences(
        visibleSource(body, false),
        visibleStored(rowsOf(stored, "articles")[0]?.body as Doc, texts),
        read.renamed,
      );
      const missing = front.notes.filter((note) => !texts.has(note.id));
      if (missing.length > 0) problems.push(`${missing.length} front matter notes are missing`);
      const count = rowsOf(stored, "article_sources").length;
      if (count !== front.session.sources.length) {
        problems.push(`sources: source has ${front.session.sources.length}, stored ${count}`);
      }
      return problems;
    },
  };
  const links = front.projects.map((project) => ({ project, article: front.slug, file }));
  return [item, links];
}

export function unfinished(notices: Notices, file: string, raw: string): Item {
  const { front, body } = parseUnfinished(raw);
  const read = inlineFootnotes(convert(body));
  notices.markdown(file, lineOffset(raw, body), read.warnings);
  frontComments(notices, file, raw);
  assetImages(notices, file, read.doc);
  const row = {
    slug: front.slug,
    title: front.title,
    question: front.question,
    status: front.status,
    last_touched: notices.day(file, "last_touched", front.lastTouched),
    next_experiment: orNull(front.nextExperiment),
    evidence: front.evidence,
    project_slug: orNull(front.project),
    published: front.published,
    body: read.doc,
  };
  return {
    key: `unfinished:${front.slug}`,
    name: `unfinished ${front.slug}`,
    file,
    head: { table: "notes_unfinished", match: { slug: front.slug }, order: "slug", rows: [row] },
    children: [],
    verify: (stored) => verifyDoc(body, rowsOf(stored, "notes_unfinished")[0]?.body, true),
  };
}

export function profile(
  notices: Notices,
  file: string,
  raw: string,
  loaded: Profile,
): Item | undefined {
  if (loaded.name === undefined) return undefined;
  for (const key of loaded.unknownKeys) notices.add(file, `unknown key ${key} is not imported`);
  const read = inlineFootnotes(convert(loaded.body));
  notices.markdown(file, lineOffset(raw, loaded.body), read.warnings);
  frontComments(notices, file, raw);
  assetImages(notices, file, read.doc);
  const row = {
    id: 1,
    name: loaded.name,
    short_bio: orNull(loaded.shortBio),
    long_bio: orNull(loaded.longBio),
    handles: loaded.handles,
    body: read.doc,
  };
  return {
    key: "profile",
    name: "profile",
    file,
    head: { table: "profile", match: { id: 1 }, order: "id", rows: [row] },
    children: [],
    verify: (stored) => verifyDoc(loaded.body, rowsOf(stored, "profile")[0]?.body, true),
  };
}

function extraKeys(value: unknown, known: readonly string[], at: string): string[] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return [];
  return Object.keys(value)
    .filter((key) => !known.includes(key))
    .map((key) => `${at}${key.slice(0, 80)}`);
}

function unknownResumeKeys(raw: string): string[] {
  const data = parseYaml(raw) as { entries?: unknown[] };
  const entries = (data.entries ?? []).flatMap((entry, i) => {
    const evidence = (entry as { evidence?: unknown[] }).evidence ?? [];
    return [
      ...extraKeys(entry, ENTRY_KEYS, `entries[${i}].`),
      ...evidence.flatMap((one, j) =>
        extraKeys(one, EVIDENCE_KEYS, `entries[${i}].evidence[${j}].`),
      ),
    ];
  });
  return [...extraKeys(data, RESUME_KEYS, ""), ...entries];
}

export function resume(
  notices: Notices,
  file: string,
  raw: string,
  loaded: Resume,
  name: string | undefined,
): Item | undefined {
  for (const key of unknownResumeKeys(raw)) notices.add(file, `unknown key ${key} is not imported`);
  if (yamlComments(raw)) notices.add(file, "comments are not imported");
  if (loaded.pdf !== undefined) {
    notices.add(file, "the pdf entry is not imported; upload the PDF in the admin");
  }
  if (loaded.name !== name) {
    notices.add(
      file,
      "the résumé name is not stored; the site uses the profile name, which differs",
    );
  }
  if (loaded.entries.length === 0) {
    notices.add(file, "has no entries, so nothing of it is stored");
    return undefined;
  }
  const updated = `${loaded.updated}-01-01`.slice(0, 10);
  if (loaded.updated.length < 10) {
    notices.add(file, `updated is not a full day; it is stored as ${updated}`);
  }
  const rows = loaded.entries.map((entry, position) => ({
    kind: entry.kind,
    title: entry.title,
    organization: orNull(entry.organization),
    start_date: orNull(entry.start),
    end_date: orNull(entry.end),
    description: orNull(entry.description),
    evidence: entry.evidence,
    position,
    updated_at: `${updated}T00:00:00+00:00`,
  }));
  return {
    key: "resume",
    name: "resume",
    file,
    head: { table: "resume_entries", match: {}, order: "position", rows },
    children: [],
    verify: () => [],
  };
}

export function privacy(notices: Notices, file: string, raw: string): Item {
  if (raw.length > MAX_SOURCE_CHARS) {
    throw new ContentError([`${file}: source exceeds ${MAX_SOURCE_CHARS} characters`]);
  }
  const read = inlineFootnotes(convert(raw));
  notices.markdown(file, 0, read.warnings);
  assetImages(notices, file, read.doc);
  const row = { slug: "privacy", title: "Privacy", body: read.doc };
  return {
    key: "page:privacy",
    name: "page privacy",
    file,
    head: { table: "pages", match: { slug: "privacy" }, order: "slug", rows: [row] },
    children: [],
    verify: (stored) => verifyDoc(raw, rowsOf(stored, "pages")[0]?.body, true),
  };
}
