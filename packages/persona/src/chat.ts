import assert from "node:assert/strict";
import { MAX_PASSAGES } from "./preview";
import type { ChatInput, ChatProvider, ChatTurn } from "./prompt";
import { ProviderError } from "./provider";
import {
  type Evidence,
  type FactView,
  factStillEligible,
  type RetrievedRow,
  selectEvidence,
} from "./retrieve";
import { ABSTAIN_TEXT, type Checked, checkReply } from "./validate";

export const MAX_QUESTION_CHARS = 2000;
export const MAX_TURNS = 6;

export class ChatInputError extends Error {}

export type ChatRequest = { question: string; history: ChatTurn[]; page: string | null };
export type PersonaDefinition = { voice: string; boundaries: string; styleExamples: string[] };

export type ChatDeps = {
  retrieve(question: string): Promise<RetrievedRow[]>;
  facts(ids: readonly number[]): Promise<ReadonlyMap<number, FactView>>;
  persona(): Promise<PersonaDefinition>;
  provider: ChatProvider;
  allow(row: RetrievedRow): boolean;
  now(): Date;
};

export type ChatOutcome = Checked | { kind: "failed"; failure: string };

const TEXT = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.trim() !== "" && v.length <= max ? v : null;

/**
 * Reads the visitor's JSON body. Only `question`, `history` and `page` are accepted; the question is
 * at most 2000 characters, history at most six turns, and a page must be a plain slug. Anything
 * else throws ChatInputError, so no visitor field can become a role, tool or system text.
 */
export function parseChatRequest(body: unknown): ChatRequest {
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new ChatInputError();
  const { question, history, page, ...extra } = body as Record<string, unknown>;
  if (Object.keys(extra).length > 0) throw new ChatInputError();
  const q = TEXT(question, MAX_QUESTION_CHARS);
  if (q === null) throw new ChatInputError();
  const turns = history ?? [];
  if (!Array.isArray(turns) || turns.length > MAX_TURNS) throw new ChatInputError();
  const parsed = turns.map((t): ChatTurn => {
    const { role, text, ...more } = (t ?? {}) as Record<string, unknown>;
    const body = TEXT(text, MAX_QUESTION_CHARS);
    if (
      (role !== "visitor" && role !== "assistant") ||
      body === null ||
      Object.keys(more).length > 0
    ) {
      throw new ChatInputError();
    }
    return { role, text: body };
  });
  if (
    page !== undefined &&
    page !== null &&
    (typeof page !== "string" || !/^[a-z0-9][a-z0-9-]{0,99}$/.test(page))
  ) {
    throw new ChatInputError();
  }
  return { question: q, history: parsed, page: typeof page === "string" ? page : null };
}

const ids = (evidence: readonly Evidence[]): number[] =>
  evidence.flatMap((e) => (e.fact === null ? [] : [e.fact.id]));

/**
 * Answers one question from approved evidence. Facts are rechecked against the canonical view
 * before retrieval is used and again after the model replies, so a fact revoked while the answer
 * was in flight cannot support it. A provider failure is reported by kind only.
 */
export async function answerChat(
  request: ChatRequest,
  deps: ChatDeps,
  signal?: AbortSignal,
): Promise<ChatOutcome> {
  assert.ok(request.question.length <= MAX_QUESTION_CHARS, "the question is bounded");
  assert.ok(request.history.length <= MAX_TURNS, "the history is bounded");
  const rows = await deps.retrieve(request.question);
  const factIds = [
    ...new Set(rows.filter((r) => r.sourceType === "fact").map((r) => Number(r.sourceId))),
  ].filter((n) => Number.isInteger(n));
  const facts = await deps.facts(factIds);
  const evidence = selectEvidence(rows, facts, deps.now(), deps.allow, request.page);
  assert.ok(evidence.length <= MAX_PASSAGES, "retrieval is capped");
  if (evidence.length === 0) return { kind: "abstain", text: ABSTAIN_TEXT };
  const persona = await deps.persona();
  const input: ChatInput = {
    voice: persona.voice,
    boundaries: persona.boundaries,
    styleExamples: persona.styleExamples,
    question: request.question,
    history: request.history,
    passages: evidence.map((e) => ({ id: e.id, label: e.label, text: e.text })),
  };
  let reply: { text: string; citations: string[] };
  try {
    reply = await deps.provider.answer(input, signal === undefined ? {} : { signal });
  } catch (error) {
    if (error instanceof ProviderError) return { kind: "failed", failure: error.failure };
    return { kind: "failed", failure: "unavailable" };
  }
  const after = await deps.facts(ids(evidence));
  const at = deps.now();
  return checkReply(
    reply,
    evidence,
    (e) => e.fact === null || factStillEligible(e.fact, after, at),
  );
}
