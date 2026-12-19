import { commitUrl, pinUrl, type SourcePin } from "./pin";

export const NOTE_KINDS = ["source", "compare"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

export type CompareOutput = {
  readonly label: string;
  readonly caption: string;
  readonly text: string;
};

export type SourceNote = {
  readonly id: string;
  readonly kind: "source";
  readonly source: string;
  readonly excerpt?: string;
};

export type CompareNote = {
  readonly id: string;
  readonly kind: "compare";
  readonly title: string;
  readonly explanation: string;
  readonly outputs: readonly [CompareOutput, CompareOutput];
};

export type NoteBlock = SourceNote | CompareNote;

export type ResolvedSource = {
  readonly id: string;
  readonly number: number;
  readonly kind: "source";
  readonly label: string;
  readonly path: string;
  readonly lines?: string;
  readonly shortSha: string;
  readonly pinHref: string;
  readonly commitHref: string;
  readonly excerpt?: string;
};

export type ResolvedCompare = CompareNote & { readonly number: number };

export type ResolvedNote = ResolvedSource | ResolvedCompare;

export const MAX_NOTES = 50;
const MAX_LABEL = 60;
const MAX_CAPTION = 300;
const MAX_TITLE = 200;
const MAX_EXPLANATION = 1_000;
const MAX_EXCERPT = 2_000;
const MAX_OUTPUT = 4_000;
const SHORT_SHA_LENGTH = 7;
const NOTE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SOURCE_ID = /^[A-Za-z0-9_-]{1,100}$/;
const OUTPUT_COUNT = 2;
const FOOTNOTE_ITEM = /<li id="user-content-fn-([^"]+)"/g;

const SOURCE_KEYS = ["id", "kind", "source", "excerpt"];
const COMPARE_KEYS = ["id", "kind", "title", "explanation", "outputs"];
const OUTPUT_KEYS = ["label", "caption", "text"];

/** A note block that failed validation, naming the field and the reason. */
export class FootnoteError extends Error {
  readonly field: string;
  readonly reason: string;

  constructor(field: string, reason: string) {
    super(`footnote ${field} ${reason}`);
    this.name = "FootnoteError";
    this.field = field;
    this.reason = reason;
  }
}

function fail(field: string, reason: string): never {
  throw new FootnoteError(field, reason);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(
  source: Record<string, unknown>,
  field: string,
  path: string,
  max: number,
  multiline = false,
): string {
  const value = source[field];
  if (typeof value !== "string" || value.trim() === "") {
    fail(`${path}${field}`, "must be a non-empty string");
  }
  if (value.length > max) fail(`${path}${field}`, `must be at most ${max} characters`);
  if (!value.isWellFormed()) fail(`${path}${field}`, "must be well-formed Unicode");
  const body = multiline ? value.replace(/[\n\t]/g, " ") : value;
  if (/\p{Cc}/u.test(body)) fail(`${path}${field}`, "must not hold control characters");
  return value;
}

function unknownOf(
  source: Record<string, unknown>,
  known: readonly string[],
  path: string,
): string[] {
  return Object.keys(source)
    .filter((key) => !known.includes(key))
    .map((key) => `${path}${key}`);
}

function parseOutput(raw: unknown, path: string, extra: string[]): CompareOutput {
  if (!isRecord(raw)) fail(path, "must be an object");
  extra.push(...unknownOf(raw, OUTPUT_KEYS, "notes.outputs."));
  const at = `${path}.`;
  return {
    label: text(raw, "label", at, MAX_LABEL),
    caption: text(raw, "caption", at, MAX_CAPTION),
    text: text(raw, "text", at, MAX_OUTPUT, true),
  };
}

const REGISTRY: Record<
  NoteKind,
  (raw: Record<string, unknown>, id: string, path: string, extra: string[]) => NoteBlock
> = {
  source(raw, id, path, extra) {
    extra.push(...unknownOf(raw, SOURCE_KEYS, "notes."));
    const source = raw.source;
    if (typeof source !== "string" || !SOURCE_ID.test(source)) {
      fail(`${path}.source`, "must name a pinned source id");
    }
    const excerpt =
      raw.excerpt === undefined ? undefined : text(raw, "excerpt", `${path}.`, MAX_EXCERPT, true);
    return { id, kind: "source", source, ...(excerpt === undefined ? {} : { excerpt }) };
  },
  compare(raw, id, path, extra) {
    extra.push(...unknownOf(raw, COMPARE_KEYS, "notes."));
    const outputs = raw.outputs;
    if (!Array.isArray(outputs) || outputs.length !== OUTPUT_COUNT) {
      fail(`${path}.outputs`, "must hold exactly two pre-rendered outputs");
    }
    const first = parseOutput(outputs[0], `${path}.outputs[0]`, extra);
    const second = parseOutput(outputs[1], `${path}.outputs[1]`, extra);
    return {
      id,
      kind: "compare",
      title: text(raw, "title", `${path}.`, MAX_TITLE),
      explanation: text(raw, "explanation", `${path}.`, MAX_EXPLANATION),
      outputs: [first, second],
    };
  },
};

/**
 * Parses the `notes` front matter list into typed blocks. Only the kinds in
 * the registry are accepted, so a note can never carry code to run. A note id
 * is a lowercase footnote label and must be unique within the essay.
 */
export function parseNotes(raw: unknown, extra: string[]): NoteBlock[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) fail("notes", "must be a list");
  if (raw.length > MAX_NOTES) fail("notes", `must hold at most ${MAX_NOTES} notes`);
  const seen = new Set<string>();
  return raw.map((item, index) => {
    const path = `notes[${index}]`;
    if (!isRecord(item)) fail(path, "must be an object");
    const id = item.id;
    if (typeof id !== "string" || !NOTE_ID.test(id)) {
      fail(`${path}.id`, "must be a lowercase footnote label joined by hyphens");
    }
    if (seen.has(id)) fail("notes", `gives ${id} to two notes`);
    seen.add(id);
    const kind = item.kind;
    if (!NOTE_KINDS.includes(kind as NoteKind)) {
      fail(`${path}.kind`, `must be one of ${NOTE_KINDS.join(", ")}`);
    }
    return REGISTRY[kind as NoteKind](item, id, path, extra);
  });
}

/** The footnote ids of a rendered essay, in the order the text first cites them. */
export function footnoteIdsOf(html: string): string[] {
  return [...html.matchAll(FOOTNOTE_ITEM)].map((match) => match[1] ?? "");
}

function lineLabel(pin: SourcePin): string | undefined {
  return pin.lines ? `${pin.lines.start}-${pin.lines.end}` : undefined;
}

/**
 * Pairs every typed note with its footnote number and, for a source note,
 * with the pinned source it names. A note whose footnote or source is absent
 * throws, so a broken essay fails the build instead of shipping a dead note.
 */
export function resolveNotes(
  blocks: readonly NoteBlock[],
  footnoteIds: readonly string[],
  sources: readonly SourcePin[],
): ResolvedNote[] {
  const resolved = blocks.map((block): ResolvedNote => {
    const index = footnoteIds.indexOf(block.id);
    if (index < 0) fail(`notes.${block.id}`, `has no footnote [^${block.id}] in the essay`);
    const number = index + 1;
    if (block.kind === "compare") return { ...block, number };
    const pin = sources.find((candidate) => candidate.id === block.source);
    if (pin === undefined) fail(`notes.${block.id}`, `names the missing source ${block.source}`);
    const lines = lineLabel(pin);
    return {
      id: block.id,
      number,
      kind: "source",
      label: pin.label,
      path: pin.path,
      ...(lines === undefined ? {} : { lines }),
      shortSha: pin.commit.slice(0, SHORT_SHA_LENGTH),
      pinHref: pinUrl(pin),
      commitHref: commitUrl(pin),
      ...(block.excerpt === undefined ? {} : { excerpt: block.excerpt }),
    };
  });
  return resolved.sort((a, b) => a.number - b.number);
}
