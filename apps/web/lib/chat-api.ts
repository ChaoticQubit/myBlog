import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { type Connection, connect, type Env } from "@myblog/db/client";
import {
  answerChat,
  type ChatDeps,
  ChatInputError,
  type PersonaDefinition,
  parseChatRequest,
} from "@myblog/persona/chat";
import type { ChatProvider } from "@myblog/persona/prompt";
import { ProviderError, providerFromEnv } from "@myblog/persona/provider";
import type { FactView, RetrievedRow } from "@myblog/persona/retrieve";
import { MAX_CANDIDATES } from "@myblog/search/rank";
import { assertNotProduction } from "../../../fixtures/guard";
import { databaseDeps, embedFromEnv, readSearchable, type Searchable } from "./search-api";

export const MAX_BODY_BYTES = 20_000;
export const DEADLINE_MS = 20_000;
export const DEFAULT_VOICE =
  "Concise and conversational, with concrete technical examples and explicit uncertainty.";
const CONTACT = [{ label: "Contact", url: "/contact" }];
const STOP = new Set(
  "the and for are but not you your with this that what when where which who how why was were has have had does did can could would should about from into over than then them they their there here its his her him she our out any all one".split(
    " ",
  ),
);

export type ChatApiDeps = {
  readonly killed: boolean;
  readonly provider: ChatProvider | null;
  readonly aiEnabled: () => Promise<boolean>;
  readonly takeBudget: (visitor: string) => Promise<boolean>;
  readonly chat: Omit<ChatDeps, "provider">;
  readonly host: string;
};

type Failure = "bad_request" | "unavailable" | "timeout" | "rate_limited" | "forbidden";
const STATUS: Record<Failure, number> = {
  bad_request: 400,
  forbidden: 403,
  rate_limited: 429,
  unavailable: 503,
  timeout: 504,
};
const HEADERS: Record<string, string> = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};

function fail(error: Failure): Response {
  const retry: Record<string, string> = error === "rate_limited" ? { "Retry-After": "300" } : {};
  return Response.json({ error }, { status: STATUS[error], headers: { ...HEADERS, ...retry } });
}

/** True when AI_DISABLED is set to anything but empty, 0 or false. */
export function isKilled(env: Env): boolean {
  const raw = (env.AI_DISABLED ?? "").trim().toLowerCase();
  return raw !== "" && raw !== "0" && raw !== "false";
}

/**
 * A budget key for the caller that is not their address: a hash of the first forwarded address
 * and an optional salt, cut to 32 URL-safe characters, which is what chat_budget_take accepts.
 */
export function visitorKey(request: Request, salt: string): string {
  const forwarded = request.headers.get("x-forwarded-for") ?? request.headers.get("x-real-ip");
  const address = (forwarded ?? "unknown").split(",")[0]?.trim() || "unknown";
  return createHash("sha256").update(`${salt}\0${address}`).digest("base64url").slice(0, 32);
}

/** Words of a question as an OR query, so a long natural question can still match. */
export function keywordQuery(question: string): string {
  const words = question.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
  return [...new Set(words.filter((w) => !STOP.has(w)))].slice(0, 12).join(" or ");
}

async function readBody(request: Request): Promise<unknown> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) throw new ChatInputError();
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
    throw new ChatInputError();
  }
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) throw new ChatInputError();
  try {
    return JSON.parse(text);
  } catch {
    throw new ChatInputError();
  }
}

/**
 * The host the browser addressed: the Host header, which survives `next start -H 0.0.0.0`, and
 * the host of `request.url` only when the header is absent.
 */
export function requestHost(request: Request): string {
  const header = request.headers.get("host");
  return header !== null && header !== "" ? header : new URL(request.url).host;
}

function sameOrigin(request: Request, host: string): boolean {
  const origin = request.headers.get("origin");
  if (origin === null) return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * Answers one POST /api/chat as JSON and nothing else. The kill switch, key, settings flag and
 * budget are checked before any retrieval or model call, input is bounded at the boundary, the
 * model call is cancelled when the visitor disconnects, and every failure is a bare status with no
 * detail. Neither the question, any passage nor the provider's error is logged.
 */
export async function chatResponse(request: Request, deps: ChatApiDeps): Promise<Response> {
  try {
    if (!sameOrigin(request, deps.host)) return fail("forbidden");
    let parsed: ReturnType<typeof parseChatRequest>;
    try {
      parsed = parseChatRequest(await readBody(request));
    } catch (error) {
      if (error instanceof ChatInputError) return fail("bad_request");
      throw error;
    }
    if (deps.killed || deps.provider === null) return fail("unavailable");
    if (!(await deps.aiEnabled())) return fail("unavailable");
    const salt = process.env.CHAT_VISITOR_SALT ?? "";
    if (!(await deps.takeBudget(visitorKey(request, salt)))) return fail("rate_limited");
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(DEADLINE_MS)]);
    const outcome = await answerChat(parsed, { ...deps.chat, provider: deps.provider }, signal);
    if (outcome.kind === "failed")
      return fail(outcome.failure === "timeout" ? "timeout" : "unavailable");
    const body =
      outcome.kind === "answer"
        ? { kind: "answer", text: outcome.text, citations: outcome.citations }
        : { kind: "abstain", text: outcome.text, links: CONTACT };
    return Response.json(body, { headers: HEADERS });
  } catch (error) {
    console.error("chat failed", error instanceof Error ? error.name : "unknown");
    return fail("unavailable");
  }
}

type Row = {
  passage_id: string | number;
  source_type: string;
  source_id: string;
  url: string;
  title: string;
  passage: string;
  method: RetrievedRow["method"];
  score: number;
  generation: number;
};

const readers = new Map<string, Connection>();

function reader(env: Env): Connection {
  const key = env.DATABASE_URL_WEB_READER ?? "";
  let found = readers.get(key);
  if (found === undefined) {
    found = connect("web_reader", env);
    readers.set(key, found);
  }
  return found;
}

function allowed(row: RetrievedRow, searchable: Searchable, live: ReadonlySet<string>): boolean {
  if (row.sourceType === "essay" || row.sourceType === "update") {
    return searchable.essays.has(row.sourceId);
  }
  if (row.sourceType === "unfinished") return searchable.unfinished.has(row.sourceId);
  if (row.sourceType === "project") return live.has(row.sourceId);
  return row.sourceType === "resume" || row.sourceType === "fact";
}

/** Reads from the database as `web_reader` through the public views and functions only. */
export function databaseChat(
  env: Env,
): Omit<ChatDeps, "provider"> & Pick<ChatApiDeps, "aiEnabled" | "takeBudget"> {
  const searchable = readSearchable(env);
  const embed = embedFromEnv(env);
  const projects = databaseDeps(env).liveProjects;
  return {
    async retrieve(question) {
      const { sql } = reader(env);
      const vector = await embed(question);
      const literal = vector === null ? null : `[${vector.join(",")}]`;
      const rows = await sql<Row[]>`
        select passage_id, source_type, source_id, url, title, passage, method, score, generation
        from chat_passages_query(${keywordQuery(question)}, ${literal}, ${MAX_CANDIDATES})`;
      const mapped = rows.map(
        (r): RetrievedRow => ({
          passageId: Number(r.passage_id),
          sourceType: r.source_type,
          sourceId: r.source_id,
          url: r.url,
          title: r.title,
          passage: r.passage,
          method: r.method,
          score: Number(r.score),
          generation: r.generation,
        }),
      );
      const slugs = [
        ...new Set(mapped.filter((r) => r.sourceType === "project").map((r) => r.sourceId)),
      ];
      const live = slugs.length === 0 ? new Set<string>() : await projects(slugs);
      return mapped.filter((r) => allowed(r, searchable, live));
    },
    async facts(ids) {
      const out = new Map<number, FactView>();
      if (ids.length === 0) return out;
      const { sql } = reader(env);
      const rows = await sql<
        {
          id: string | number;
          effective_from: Date | null;
          effective_to: Date | null;
          generation: number;
        }[]
      >`select id, effective_from, effective_to, generation from public_persona_facts
        where id in ${sql(ids)}`;
      for (const r of rows) {
        out.set(Number(r.id), {
          id: Number(r.id),
          effectiveFrom: r.effective_from,
          effectiveTo: r.effective_to,
          generation: r.generation,
        });
      }
      return out;
    },
    async persona(): Promise<PersonaDefinition> {
      const { sql } = reader(env);
      const rows = await sql<{ voice: string; style_examples: unknown; boundaries: string }[]>`
        select voice, style_examples, boundaries from public_persona_version limit 1`;
      const row = rows[0];
      if (row === undefined) return { voice: DEFAULT_VOICE, boundaries: "", styleExamples: [] };
      const examples = Array.isArray(row.style_examples)
        ? row.style_examples.filter((e): e is string => typeof e === "string")
        : [];
      return { voice: row.voice, boundaries: row.boundaries, styleExamples: examples };
    },
    allow: () => true,
    now: () => new Date(),
    async aiEnabled() {
      const { sql } = reader(env);
      const rows = await sql<{ value: unknown }[]>`
        select value from public_settings where key = 'ai_enabled'`;
      return rows[0]?.value === true;
    },
    async takeBudget(visitor) {
      const { sql } = reader(env);
      const rows = await sql<{ taken: boolean }[]>`select chat_budget_take(${visitor}) as taken`;
      return rows[0]?.taken === true;
    },
  };
}

export const FAKE_CHAT_FLAG = "MYBLOG_E2E_FAKE_CHAT";
const FAKE_BUDGET = 3;
const fakeCounts = new Map<string, number>();
const SAMPLES = [
  {
    id: 1,
    slug: "where-does-an-agent-wake-up",
    title: "Sample essay: where does an agent wake up (2025)",
    passage: "Sample text. A second process takes the same run id when the first one restarts.",
    words: ["agent", "wake", "run", "restart", "process"],
  },
  {
    id: 2,
    slug: "one-markdown-file-five-exits",
    title: "Sample essay: one Markdown file, five exits (2024)",
    passage: "Sample text. One Markdown file can leave the site as a page, a feed entry or a hit.",
    words: ["markdown", "file", "exits", "feed", "search"],
  },
];

function fakeRows(question: string): RetrievedRow[] {
  const asked = new Set(question.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
  return SAMPLES.filter((s) => s.words.some((w) => asked.has(w))).map(
    (s): RetrievedRow => ({
      passageId: s.id,
      sourceType: "essay",
      sourceId: s.slug,
      url: `/writing/${s.slug}`,
      title: s.title,
      passage: s.passage,
      method: "fulltext",
      score: 1,
      generation: 1,
    }),
  );
}

const fakeProvider: ChatProvider = {
  async answer(input, call) {
    const question = input.question.toLowerCase();
    if (question.includes("sample-timeout")) throw new ProviderError("timeout");
    if (question.includes("sample-down")) throw new ProviderError("unavailable");
    if (question.includes("sample-hang")) {
      await new Promise<never>((_, reject) => {
        const stop = () => reject(new ProviderError("aborted"));
        if (call?.signal?.aborted) stop();
        else call?.signal?.addEventListener("abort", stop, { once: true });
      });
    }
    const first = input.passages[0];
    if (first === undefined || question.includes("sample-unsupported")) {
      return { text: "Sample reply.", citations: [] };
    }
    return { text: `Sample answer. ${first.text}`, citations: [first.id] };
  },
};

/**
 * Whole-route dependencies that need no database or key, for the browser tests only: sample
 * passages, a provider that answers from them and fails on trigger words, and an in-memory budget
 * of three questions per visitor.
 */
function fakeChatDeps(request: Request): ChatApiDeps {
  return {
    killed: false,
    provider: fakeProvider,
    aiEnabled: async () => true,
    takeBudget: async (visitor) => {
      const taken = (fakeCounts.get(visitor) ?? 0) + 1;
      fakeCounts.set(visitor, taken);
      return taken <= FAKE_BUDGET;
    },
    chat: {
      retrieve: async (question) => fakeRows(question),
      facts: async () => new Map(),
      persona: async () => ({ voice: DEFAULT_VOICE, boundaries: "", styleExamples: [] }),
      allow: () => true,
      now: () => new Date(),
    },
    host: requestHost(request),
  };
}

/**
 * The dependencies the route uses: the kill switch, the Claude provider and the database. With
 * MYBLOG_E2E_FAKE_CHAT=1 they are the in-memory fake instead, which is refused on any Vercel deploy.
 */
export function productionDeps(request: Request, env: Env = process.env): ChatApiDeps {
  if (env[FAKE_CHAT_FLAG] === "1") {
    assertNotProduction(env);
    assert.ok(
      (env.VERCEL ?? "") === "" && (env.VERCEL_ENV ?? "") === "",
      "the fake chat is for local browser tests and never runs on a Vercel deploy",
    );
    return fakeChatDeps(request);
  }
  const { aiEnabled, takeBudget, ...chat } = databaseChat(env);
  return {
    killed: isKilled(env),
    provider: providerFromEnv(env),
    aiEnabled,
    takeBudget,
    chat,
    host: requestHost(request),
  };
}
