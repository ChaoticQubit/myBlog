import assert from "node:assert/strict";
import { isEligible, type PersonaFactState } from "./eligibility";

export type PreviewFact = PersonaFactState & { id: number; label: string; body: string };
export type Passage = { id: string; label: string; text: string };
export type ProviderInput = { voice: string; question: string; passages: Passage[] };
export type ProviderReply = { text: string; citations: string[] };
export type Provider = { answer(input: ProviderInput): Promise<ProviderReply> };

export type Preview =
  { kind: "answer"; text: string; labels: string[] } | { kind: "abstain"; text: string };

export const MAX_PASSAGES = 6;
const ABSTAIN = "No approved fact supports an answer to this question.";

/**
 * A provider that never leaves the process: it answers with the best-matching passage verbatim
 * and cites it. It is the only provider the admin preview uses, so no model is ever called.
 */
export const fakeProvider: Provider = {
  async answer(input) {
    const best = input.passages[0];
    if (best === undefined) return { text: "", citations: [] };
    return { text: best.text, citations: [best.id] };
  },
};

function words(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
}

/**
 * Retrieval for the preview. Eligibility is applied before ranking, so an ineligible fact never
 * reaches the scorer or the provider. Passages are ranked by shared words and capped.
 */
export function retrieve(question: string, facts: readonly PreviewFact[], now: Date): Passage[] {
  const asked = words(question);
  return facts
    .filter((fact) => isEligible(fact, now, fact.generation))
    .map((fact) => {
      const have = words(`${fact.label} ${fact.body}`);
      let score = 0;
      for (const w of asked) if (have.has(w)) score += 1;
      return { score, passage: { id: `fact:${fact.id}`, label: fact.label, text: fact.body } };
    })
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_PASSAGES)
    .map((hit) => hit.passage);
}

/**
 * Answers a question from approved facts only. The reply is released only when every citation
 * is in the retrieved set and at least one is cited; anything else abstains.
 */
export async function groundedPreview(args: {
  question: string;
  voice: string;
  facts: readonly PreviewFact[];
  now: Date;
  provider: Provider;
}): Promise<Preview> {
  assert(args.question.length <= 2000, "the preview question is bounded");
  const passages = retrieve(args.question, args.facts, args.now);
  if (passages.length === 0) return { kind: "abstain", text: ABSTAIN };
  const reply = await args.provider.answer({
    voice: args.voice,
    question: args.question,
    passages,
  });
  const known = new Map(passages.map((p) => [p.id, p.label]));
  const valid =
    reply.citations.length > 0 &&
    reply.citations.every((id) => known.has(id)) &&
    reply.text.trim() !== "";
  if (!valid) return { kind: "abstain", text: ABSTAIN };
  return {
    kind: "answer",
    text: reply.text,
    labels: reply.citations.map((id) => known.get(id) as string),
  };
}
