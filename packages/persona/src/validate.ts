import assert from "node:assert/strict";
import { CONTRACT } from "./prompt";
import type { Evidence } from "./retrieve";

export const MAX_ANSWER_CHARS = 1500;
export const ABSTAIN_TEXT =
  "I do not have approved material that answers this. You can reach Arman through Contact.";

export type Citation = { id: string; label: string; url: string };
export type Checked =
  { kind: "answer"; text: string; citations: Citation[] } | { kind: "abstain"; text: string };

const abstain: Checked = { kind: "abstain", text: ABSTAIN_TEXT };

function isHidden(code: number): boolean {
  return (
    (code < 0x20 && code !== 0x09 && code !== 0x0a) ||
    (code >= 0x7f && code <= 0x9f) ||
    (code >= 0x200b && code <= 0x200f) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0xfeff
  );
}

/** Plain text only: tags, markdown links, bare addresses and control characters are removed. */
export function sanitize(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]*>/g, "")
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, "")
    .split("")
    .filter((ch) => !isHidden(ch.charCodeAt(0)))
    .join("")
    .replace(/[ \t]+/g, " ")
    .trim();
}

function leaksContract(text: string): boolean {
  const folded = text.toLowerCase();
  return CONTRACT.split("\n").some((line) => folded.includes(line.slice(0, 48).toLowerCase()));
}

/**
 * Releases a reply only when every cited id is in the retrieved set, at least one is cited, no
 * fact the model saw has been withdrawn meanwhile, and the sanitized text is non-empty, bounded
 * and does not repeat the instructions. Anything else becomes the fixed abstention.
 */
export function checkReply(
  reply: { text: string; citations: readonly string[] },
  evidence: readonly Evidence[],
  stillEligible: (item: Evidence) => boolean,
): Checked {
  const known = new Map(evidence.map((e) => [e.id, e]));
  assert.equal(known.size, evidence.length, "evidence ids are unique");
  if (!evidence.every(stillEligible)) return abstain;
  const cited = [...new Set(reply.citations)];
  if (cited.length === 0 || !cited.every((id) => known.has(id))) return abstain;
  const text = sanitize(reply.text);
  if (text === "" || text.length > MAX_ANSWER_CHARS || leaksContract(text)) return abstain;
  const citations = cited.map((id) => {
    const e = known.get(id) as Evidence;
    return { id, label: e.label, url: e.url };
  });
  return { kind: "answer", text, citations };
}
