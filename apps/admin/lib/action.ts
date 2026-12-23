import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { Connection } from "@myblog/db/client";
import type { Problem, SaveAnswer, SaveRequest } from "@myblog/ui/admin/useSave";
import { type Database, withDatabase } from "./database.ts";

export const DEFAULT_MAX_BYTES = 1024 * 1024;
const REMEMBERED_SAVES = 32;
const SAVE_ID = /^[A-Za-z0-9-]{8,64}$/;

export type Tx = Parameters<Parameters<Connection["sql"]["begin"]>[1]>[0];
export type Parsed<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly problems: readonly Problem[] };
export type SaveOutcome<V> = Exclude<SaveAnswer<V>, { status: "unexpected" }>;

export type CommandRoute<T, V> = {
  parse: (value: unknown) => Parsed<T>;
  run: (connection: Connection, data: T, version: string | null) => Promise<SaveOutcome<V>>;
  maxBytes?: number;
  constraints?: Readonly<Record<string, Problem>>;
};

export type ActionRoute<T, V> = Omit<CommandRoute<T, V>, "run"> & {
  save: (tx: Tx, data: T, version: string | null) => Promise<SaveOutcome<V>>;
};

export type ActionDeps = {
  database?: Database;
  log?: (message: string, detail: unknown) => void;
};

const taken = (what: string): Problem => ({
  path: "slug",
  reason: `${what} already uses this address. Choose a different one.`,
});

const CONSTRAINTS: Readonly<Record<string, Problem>> = {
  articles_slug_key: taken("Another article"),
  articles_previous_slugs_unique: taken("Another article"),
  notes_unfinished_slug_key: taken("Another note"),
  projects_slug_key: taken("Another project"),
  pages_pkey: taken("Another page"),
};

const FALLBACKS: Readonly<Record<string, string>> = {
  "23505": "Something else already uses one of these values. Change it and save again.",
  "23514": "One of the values is not allowed. Check the fields and save again.",
  "23503":
    "This points to something that does not exist, or something else still uses it. Reload the page and try again.",
};

/**
 * The problem the owner can fix behind a database error, or null when it is not theirs to fix.
 * Only the error code and constraint name are read, never its text or row values.
 */
export function ownerProblem(
  error: unknown,
  constraints: Readonly<Record<string, Problem>> = {},
): Problem | null {
  const { code, constraint_name: name } = (error ?? {}) as {
    code?: unknown;
    constraint_name?: unknown;
  };
  if (typeof code !== "string" || !Object.hasOwn(FALLBACKS, code)) return null;
  const known = { ...CONSTRAINTS, ...constraints };
  if (typeof name === "string" && Object.hasOwn(known, name)) return known[name] as Problem;
  return { path: "", reason: FALLBACKS[code] as string };
}

function describe(error: unknown): unknown {
  if (!(error instanceof Error)) return String(error);
  const { code, constraint_name: constraint } = error as Error & {
    code?: string;
    constraint_name?: string;
  };
  return { name: error.name, code, constraint, message: error.message, stack: error.stack };
}

class NotSaved<V> {
  constructor(readonly outcome: SaveOutcome<V>) {}
}

async function transact<T, V>(
  connection: Connection,
  save: ActionRoute<T, V>["save"],
  data: T,
  version: string | null,
): Promise<SaveOutcome<V>> {
  try {
    const committed = await connection.sql.begin(async (tx) => {
      const outcome = await save(tx, data, version);
      if (outcome.status !== "saved") throw new NotSaved(outcome);
      assert(outcome.version !== "", "a saved row needs a version");
      return { outcome };
    });
    return committed.outcome as SaveOutcome<V>;
  } catch (error) {
    if (error instanceof NotSaved) return error.outcome as SaveOutcome<V>;
    throw error;
  }
}

async function readBody(request: Request, maxBytes: number): Promise<Buffer | null> {
  if (Number(request.headers.get("content-length")) > maxBytes) return null;
  if (request.body === null) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    if (size > maxBytes) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function envelope(bytes: Buffer): SaveRequest<unknown> | null {
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
  if (typeof body !== "object" || body === null || !Object.hasOwn(body, "value")) return null;
  const { save, version, value } = body as Record<string, unknown>;
  if (typeof save !== "string" || !SAVE_ID.test(save)) return null;
  if (version !== null && (typeof version !== "string" || !version || version.length > 100)) {
    return null;
  }
  return { save, version, value };
}

const STATUS: Readonly<Record<SaveAnswer<unknown>["status"], number>> = {
  saved: 200,
  invalid: 422,
  not_found: 404,
  conflict: 409,
  unexpected: 500,
};

const reply = <V>(answer: SaveAnswer<V>, status = STATUS[answer.status]): Response =>
  Response.json(answer, { status });

const refuse = (status: number, reason: string): Response =>
  reply({ status: "invalid", problems: [{ path: "", reason }] }, status);

/**
 * Turns a parser and a save function into the POST handler of one admin save route.
 * The save function runs in a transaction that commits only when it answers "saved".
 */
export function action<T, V>(
  { save, ...route }: ActionRoute<T, V>,
  deps: ActionDeps = {},
): (request: Request) => Promise<Response> {
  return command({ ...route, run: (c, data, version) => transact(c, save, data, version) }, deps);
}

/**
 * The same POST handler for work that opens its own transaction.
 * A request repeated with the same save id and body gets the first saved answer back.
 */
export function command<T, V>(
  route: CommandRoute<T, V>,
  { database = withDatabase, log = console.error }: ActionDeps = {},
): (request: Request) => Promise<Response> {
  const maxBytes = route.maxBytes ?? DEFAULT_MAX_BYTES;
  assert(Number.isInteger(maxBytes) && maxBytes > 0, "the size limit must be a positive integer");
  const remembered = new Map<string, { digest: string; answer: Promise<SaveAnswer<V>> }>();

  async function run({ value, version }: SaveRequest<unknown>): Promise<SaveAnswer<V>> {
    try {
      const parsed = route.parse(value);
      if (!parsed.ok) return { status: "invalid", problems: [...parsed.problems] };
      return await database((c) => route.run(c, parsed.data, version));
    } catch (error) {
      const problem = ownerProblem(error, route.constraints);
      if (problem) return { status: "invalid", problems: [problem] };
      const id = randomUUID();
      log(`admin save failed (${id})`, describe(error));
      return { status: "unexpected", id };
    }
  }

  return async (request) => {
    if (request.headers.get("content-type") !== "application/json") {
      return refuse(415, "Changes must be sent as JSON. Reload the page and try again.");
    }
    const bytes = await readBody(request, maxBytes).catch(() => undefined);
    if (bytes === null) return refuse(413, "This is too large to save. Make it shorter.");
    const sent = bytes && envelope(bytes);
    if (!bytes || !sent) {
      return refuse(400, "The changes could not be read. Reload the page and try again.");
    }
    const digest = createHash("sha256").update(bytes).digest("hex");
    const earlier = remembered.get(sent.save);
    if (earlier?.digest === digest) return reply(await earlier.answer);
    const entry = { digest, answer: run(sent) };
    remembered.set(sent.save, entry);
    const [oldest] = remembered.keys();
    if (remembered.size > REMEMBERED_SAVES && oldest !== undefined) remembered.delete(oldest);
    const answer = await entry.answer;
    if (answer.status !== "saved" && remembered.get(sent.save) === entry) {
      remembered.delete(sent.save);
    }
    return reply(answer);
  };
}
