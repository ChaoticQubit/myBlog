import assert from "node:assert/strict";
import { type Connection, connect, type Env } from "@myblog/db/client";
import { EMBED_DIMENSIONS, EmbedError, embedAll } from "@myblog/search/embed";
import {
  type Candidate,
  CursorError,
  MAX_CANDIDATES,
  MAX_QUERY_CHARS,
  normalizeQuery,
  pageOf,
  parseCursor,
  rank,
} from "@myblog/search/rank";

export const EMBED_TIMEOUT_MS = 1500;
export const DEADLINE_MS = 5000;

export type Searchable = {
  readonly essays: ReadonlySet<string>;
  readonly unfinished: ReadonlySet<string>;
};

export type SearchDeps = {
  readonly searchable: Searchable;
  readonly embed: (text: string) => Promise<number[] | null>;
  readonly query: (text: string, embedding: number[] | null) => Promise<Candidate[]>;
  readonly liveProjects: (slugs: readonly string[]) => Promise<ReadonlySet<string>>;
  readonly deadlineMs?: number;
};

type Failure = "bad_query" | "query_too_long" | "bad_cursor" | "unavailable";

const STATUS: Record<Failure, number> = {
  bad_query: 400,
  query_too_long: 400,
  bad_cursor: 400,
  unavailable: 503,
};

const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8" } as const;

function failure(error: Failure): Response {
  return Response.json(
    { error },
    { status: STATUS[error], headers: { ...JSON_HEADERS, "Cache-Control": "no-store" } },
  );
}

/**
 * Reads the build's list of what may be searched from MYBLOG_SEARCHABLE, a JSON object of
 * essay and unfinished slugs. Missing or malformed input yields an empty list, which hides
 * every essay and note rather than showing one that might have been withdrawn.
 */
export function readSearchable(env: Env): Searchable {
  const empty = { essays: new Set<string>(), unfinished: new Set<string>() };
  const raw = env.MYBLOG_SEARCHABLE;
  if (raw === undefined || raw === "") return empty;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return empty;
  }
  const { essays, unfinished } = (parsed ?? {}) as Record<string, unknown>;
  const strings = (value: unknown): Set<string> =>
    new Set(Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);
  return { essays: strings(essays), unfinished: strings(unfinished) };
}

async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("deadline")), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

async function answer(url: URL, deps: SearchDeps): Promise<Response> {
  const terms = url.searchParams.getAll("q");
  const cursors = url.searchParams.getAll("cursor");
  if (terms.length !== 1) return failure("bad_query");
  if (cursors.length > 1) return failure("bad_cursor");
  const raw = terms[0] ?? "";
  if (raw.length > MAX_QUERY_CHARS) return failure("query_too_long");
  const text = normalizeQuery(raw);
  if (text === null) return failure("bad_query");
  let offset: number;
  try {
    offset = parseCursor(cursors[0] ?? null);
  } catch (error) {
    if (error instanceof CursorError) return failure("bad_cursor");
    throw error;
  }
  const embedding = await deps.embed(text);
  const found = await deps.query(text, embedding);
  const slugs = [
    ...new Set(found.filter((c) => c.sourceType === "project").map((c) => c.sourceId)),
  ];
  const live = slugs.length === 0 ? new Set<string>() : await deps.liveProjects(slugs);
  const allow = (c: Candidate): boolean => {
    if (c.sourceType === "essay" || c.sourceType === "update") {
      return deps.searchable.essays.has(c.sourceId);
    }
    if (c.sourceType === "unfinished") return deps.searchable.unfinished.has(c.sourceId);
    if (c.sourceType === "project") return live.has(c.sourceId);
    return c.sourceType === "resume";
  };
  const { results, next } = pageOf(rank(found, text, allow), offset);
  return Response.json(
    { mode: embedding === null ? "keyword" : "hybrid", results, next },
    { headers: { ...JSON_HEADERS, "Cache-Control": "public, max-age=30" } },
  );
}

/**
 * Answers one GET /api/search request as JSON and nothing else. The query and cursor are
 * bounded, the whole request has a deadline, an embed failure falls back to keyword ranking,
 * and any other failure becomes a bare 503 with no detail about the cause.
 */
export async function searchResponse(url: URL, deps: SearchDeps): Promise<Response> {
  assert.ok(deps.searchable !== undefined, "search needs the build's searchable list");
  try {
    return await within(deps.deadlineMs ?? DEADLINE_MS, answer(url, deps));
  } catch (error) {
    console.error("search failed", error instanceof Error ? error.name : "unknown");
    return failure("unavailable");
  }
}

/** Embeds the query through the embed function; null when it is unset, slow or failing. */
export function embedFromEnv(
  env: Env,
  timeoutMs: number = EMBED_TIMEOUT_MS,
): (text: string) => Promise<number[] | null> {
  return async (text) => {
    const url = env.EMBED_URL ?? "";
    const secret = env.EMBED_SECRET ?? "";
    if (url === "" || secret === "") return null;
    try {
      const [vector] = await embedAll([text], { url, secret, timeoutMs });
      assert.equal(vector?.length, EMBED_DIMENSIONS, "a query vector has the index dimensions");
      return vector ?? null;
    } catch (error) {
      if (error instanceof EmbedError) return null;
      throw error;
    }
  };
}

type Row = {
  passage_id: string | number;
  source_type: string;
  source_id: string;
  anchor: string;
  url: string;
  title: string;
  passage: string;
  method: Candidate["method"];
  score: number;
  published_on: string | null;
};

let shared: Connection | undefined;

function reader(env: Env): Connection {
  shared ??= connect("web_reader", env);
  return shared;
}

/** Queries and project checks as `web_reader`, through the public function and view only. */
export function databaseDeps(env: Env): Pick<SearchDeps, "query" | "liveProjects"> {
  return {
    async query(text, embedding) {
      const { sql } = reader(env);
      const vector = embedding === null ? null : `[${embedding.join(",")}]`;
      const rows = await sql<Row[]>`
        select passage_id, source_type, source_id, anchor, url, title, passage, method, score,
               published_on::text as published_on
        from search_passages_query(${text}, ${vector}, ${MAX_CANDIDATES})`;
      return rows.map((row) => ({
        passageId: Number(row.passage_id),
        sourceType: row.source_type,
        sourceId: row.source_id,
        anchor: row.anchor,
        url: row.url,
        title: row.title,
        passage: row.passage,
        method: row.method,
        score: Number(row.score),
        publishedOn: row.published_on,
      }));
    },
    async liveProjects(slugs) {
      const { sql } = reader(env);
      const rows = await sql<{ slug: string }[]>`
        select slug from public_projects where slug in ${sql(slugs)}`;
      return new Set(rows.map((row) => row.slug));
    },
  };
}

/** The dependencies the route uses: the build's searchable list, the embed function and the database. */
export function productionDeps(env: Env = process.env): SearchDeps {
  return {
    searchable: readSearchable({
      ...env,
      MYBLOG_SEARCHABLE: env.MYBLOG_SEARCHABLE ?? process.env.MYBLOG_SEARCHABLE,
    }),
    embed: embedFromEnv(env),
    ...databaseDeps(env),
  };
}
