import { describe, expect, test } from "bun:test";
import {
  fakeProvider,
  groundedPreview,
  type PreviewFact,
  type Provider,
  retrieve,
} from "./preview";

const NOW = new Date("2026-06-15T12:00:00Z");

function fact(id: number, label: string, body: string, over: Partial<PreviewFact> = {}) {
  return {
    id,
    label,
    body,
    audience: "public",
    approvedAt: new Date("2026-06-01T00:00:00Z"),
    effectiveFrom: null,
    effectiveTo: null,
    expiresAt: null,
    revokedAt: null,
    generation: 1,
    ...over,
  } as PreviewFact;
}

const approved = fact(1, "Sample garden", "Sample note: the garden has twelve sample tomatoes.");
const draft = fact(2, "Sample secret", "Sample note: tomatoes secret draft.", {
  audience: "private",
  approvedAt: null,
});
const expired = fact(3, "Sample old", "Sample note: tomatoes expired.", {
  expiresAt: new Date("2026-06-10T00:00:00Z"),
});
const revoked = fact(4, "Sample gone", "Sample note: tomatoes revoked.", {
  revokedAt: new Date("2026-06-12T00:00:00Z"),
  generation: 2,
});

describe("retrieve", () => {
  test("ineligible facts never reach ranking", () => {
    const hits = retrieve("tomatoes", [approved, draft, expired, revoked], NOW);
    expect(hits.map((h) => h.id)).toEqual(["fact:1"]);
  });
  test("a question with no shared word retrieves nothing", () => {
    expect(retrieve("violin", [approved], NOW)).toEqual([]);
  });
});

describe("groundedPreview", () => {
  const base = { voice: "Sample voice", now: NOW, provider: fakeProvider };
  test("answers from an approved fact and cites its label", async () => {
    const out = await groundedPreview({ ...base, question: "tomatoes?", facts: [approved] });
    expect(out).toEqual({ kind: "answer", text: approved.body, labels: ["Sample garden"] });
  });
  test("protected strings are not in the provider payload", async () => {
    const seen: string[] = [];
    const spy: Provider = {
      async answer(input) {
        seen.push(JSON.stringify(input));
        return fakeProvider.answer(input);
      },
    };
    await groundedPreview({
      ...base,
      provider: spy,
      question: "tomatoes",
      facts: [approved, draft, expired, revoked],
    });
    const payload = seen.join("");
    for (const secret of ["secret draft", "expired", "revoked"]) {
      expect(payload.includes(secret)).toBe(false);
    }
  });
  test("abstains when nothing is eligible", async () => {
    const out = await groundedPreview({ ...base, question: "tomatoes", facts: [draft] });
    expect(out.kind).toBe("abstain");
  });
  test("abstains when the provider cites an id outside the retrieved set", async () => {
    const liar: Provider = { answer: async () => ({ text: "x", citations: ["fact:99"] }) };
    const out = await groundedPreview({
      ...base,
      provider: liar,
      question: "tomatoes",
      facts: [approved],
    });
    expect(out.kind).toBe("abstain");
  });
  test("abstains when the provider cites nothing", async () => {
    const quiet: Provider = { answer: async () => ({ text: "x", citations: [] }) };
    const out = await groundedPreview({
      ...base,
      provider: quiet,
      question: "tomatoes",
      facts: [approved],
    });
    expect(out.kind).toBe("abstain");
  });
  test("an over-long question trips the assertion", async () => {
    await expect(
      groundedPreview({ ...base, question: "a".repeat(2001), facts: [approved] }),
    ).rejects.toThrow("bounded");
  });
});
