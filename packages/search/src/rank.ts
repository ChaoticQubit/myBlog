import assert from "node:assert/strict";

export const MAX_QUERY_CHARS = 200;
export const MAX_CANDIDATES = 50;
export const PAGE_SIZE = 10;
export const MAX_OFFSET = 90;
export const RRF_K = 60;
export const SEMANTIC_MIN = 0.79;
export const SNIPPET_CHARS = 240;

const METHODS = ["fulltext", "fuzzy", "semantic"] as const;
const KINDS = ["essay", "project", "unfinished", "resume", "page", "shelf"] as const;
const EXACT_BONUS = 1;

export type Method = (typeof METHODS)[number];
export type Kind = (typeof KINDS)[number];

export type Candidate = {
  readonly passageId: number;
  readonly sourceType: string;
  readonly sourceId: string;
  readonly anchor: string;
  readonly url: string;
  readonly title: string;
  readonly passage: string;
  readonly method: Method;
  readonly score: number;
  readonly publishedOn: string | null;
};

export type Hit = {
  readonly kind: Kind;
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly date: string | null;
};

export class CursorError extends Error {}

const PAGES_WITH_A_ROUTE: ReadonlySet<string> = new Set(["privacy"]);

/**
 * False for a released page the site serves at no address, so no hit or citation leads to a 404.
 */
export function hasPage(found: {
  readonly sourceType: string;
  readonly sourceId: string;
}): boolean {
  return found.sourceType !== "page" || PAGES_WITH_A_ROUTE.has(found.sourceId);
}

/**
 * Folds a query for matching: Unicode composed, control and format characters turned into
 * spaces, whitespace collapsed. Punctuation stays, since "C++" and "c#" mean something.
 * Returns null when nothing is left.
 */
export function normalizeQuery(raw: string): string | null {
  const folded = raw
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return folded === "" ? null : folded;
}

/**
 * Reads the paging cursor: an offset that is a multiple of the page size and at most MAX_OFFSET.
 * Anything else, such as a sign, an exponent, a space or a leading zero, throws CursorError.
 */
export function parseCursor(raw: string | null): number {
  if (raw === null) return 0;
  if (!/^(0|[1-9][0-9]{0,2})$/.test(raw)) throw new CursorError("the cursor is not valid");
  const offset = Number(raw);
  if (offset > MAX_OFFSET || offset % PAGE_SIZE !== 0)
    throw new CursorError("the cursor is not valid");
  return offset;
}

function fold(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/["'\u2018\u2019\u201c\u201d]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

/** A bounded excerpt of a passage around the first query word it contains, as plain text. */
export function snippet(text: string, query: string): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  if (flat.length <= SNIPPET_CHARS) return flat;
  const lower = flat.toLowerCase();
  const words = fold(query)
    .split(" ")
    .filter((word) => word.length >= 2);
  const at = words.map((word) => lower.indexOf(word)).filter((i) => i >= 0);
  const hit = at.length === 0 ? 0 : Math.min(...at);
  let start = Math.max(0, hit - 60);
  if (start > 0) {
    const space = flat.indexOf(" ", start);
    start = space >= 0 && space < hit ? space + 1 : start;
  }
  const end = Math.min(flat.length, start + SNIPPET_CHARS);
  return `${start > 0 ? "\u2026" : ""}${flat.slice(start, end).trim()}${end < flat.length ? "\u2026" : ""}`;
}

function kindOf(sourceType: string): Kind {
  const kind = sourceType === "update" ? "essay" : sourceType;
  assert.ok((KINDS as readonly string[]).includes(kind), `unknown source type ${sourceType}`);
  return kind as Kind;
}

type Fused = { candidate: Candidate; fused: number; methods: Set<Method> };

function fuse(candidates: readonly Candidate[]): Fused[] {
  const byPassage = new Map<number, Fused>();
  for (const method of METHODS) {
    const list = candidates
      .filter((c) => c.method === method)
      .sort((a, b) => b.score - a.score || a.passageId - b.passageId);
    assert.ok(list.length <= MAX_CANDIDATES, `at most ${MAX_CANDIDATES} ${method} candidates`);
    list.forEach((candidate, index) => {
      const entry = byPassage.get(candidate.passageId) ?? {
        candidate,
        fused: 0,
        methods: new Set<Method>(),
      };
      if (entry.methods.has(method)) return;
      entry.methods.add(method);
      entry.fused += 1 / (RRF_K + index + 1);
      byPassage.set(candidate.passageId, entry);
    });
  }
  return [...byPassage.values()];
}

/**
 * Ranks passages into pages. Candidates are fused by reciprocal rank across the three methods,
 * a passage that only meaning found must clear SEMANTIC_MIN, the filter drops hits the caller
 * cannot show, and each page keeps its strongest passage. A page whose title equals the query
 * comes first. Ties break on the newest date, the url, then the title, so the order never varies.
 */
export function rank(
  candidates: readonly Candidate[],
  query: string,
  allow: (candidate: Candidate) => boolean,
): Hit[] {
  for (const c of candidates) {
    assert.ok((METHODS as readonly string[]).includes(c.method), `unknown method ${c.method}`);
  }
  const wanted = fold(query);
  const pages = new Map<string, { best: Fused; score: number }>();
  for (const entry of fuse(candidates)) {
    const c = entry.candidate;
    if (!allow(c)) continue;
    if (entry.methods.size === 1 && entry.methods.has("semantic") && c.score < SEMANTIC_MIN)
      continue;
    const key = `${kindOf(c.sourceType)}:${c.sourceId}`;
    const seen = pages.get(key);
    if (seen === undefined || entry.fused > seen.best.fused) {
      pages.set(key, { best: entry, score: entry.fused });
    }
  }
  const ordered = [...pages.values()]
    .map(({ best, score }) => ({
      best,
      score: score + (fold(best.candidate.title) === wanted ? EXACT_BONUS : 0),
    }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        (b.best.candidate.publishedOn ?? "").localeCompare(a.best.candidate.publishedOn ?? "") ||
        a.best.candidate.url.localeCompare(b.best.candidate.url) ||
        a.best.candidate.title.localeCompare(b.best.candidate.title),
    );
  return ordered.map(({ best }) => ({
    kind: kindOf(best.candidate.sourceType),
    title: best.candidate.title,
    url: best.candidate.url,
    snippet: snippet(best.candidate.passage, query),
    date: best.candidate.publishedOn,
  }));
}

/** One page of ranked hits and the cursor for the next, or null when none remain. */
export function pageOf(
  hits: readonly Hit[],
  offset: number,
): { results: Hit[]; next: string | null } {
  assert.ok(
    offset >= 0 && offset <= MAX_OFFSET && offset % PAGE_SIZE === 0,
    "offset is a page start",
  );
  const results = hits.slice(offset, offset + PAGE_SIZE);
  const more = offset + PAGE_SIZE < hits.length && offset + PAGE_SIZE <= MAX_OFFSET;
  return { results, next: more ? String(offset + PAGE_SIZE) : null };
}
