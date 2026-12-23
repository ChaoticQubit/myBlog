import { describe, expect, test } from "bun:test";
import { lengthLine, standingLine } from "./EssayScreen";

const text = (words: string, marks?: { type: string }[]) => ({ type: "text", text: words, marks });
const paragraph = (...content: object[]) => ({ type: "paragraph", content });

describe("lengthLine", () => {
  test("counts a word split by a mark once and leaves the notes out", () => {
    const content = {
      type: "doc",
      content: [
        paragraph(text("Hel"), text("lo", [{ type: "bold" }]), text(" there"), {
          type: "note",
          attrs: { content: [text("Not counted at all")] },
        }),
        { type: "bulletList", content: [{ type: "listItem", content: [paragraph(text("One"))] }] },
      ],
    };
    expect(lengthLine(content)).toBe("3 words, about 1 min to read");
  });

  test("says one word, and more minutes for a long text", () => {
    expect(lengthLine(paragraph(text("Word")))).toBe("1 word, about 1 min to read");
    expect(lengthLine(paragraph(text("a ".repeat(2200))))).toBe(
      "2,200 words, about 10 min to read",
    );
  });
});

describe("standingLine", () => {
  test("says what visitors see for every state an essay can be in", () => {
    expect(standingLine("ready", "new")).toBe("Goes out next time you press Make it live.");
    expect(standingLine("ready", "edited")).toBe("Goes out next time you press Make it live.");
    expect(standingLine("ready", "live")).toBe("Visitors can read this.");
    expect(standingLine("draft", "hidden")).toBe("Only you can see it.");
    expect(standingLine("draft", "leaving")).toBe(
      "Leaves your site next time you press Make it live.",
    );
    expect(standingLine("draft", "unknown")).toBe("Your site could not be asked.");
    expect(standingLine("ready", "unreadable", "The title is too long.")).toBe(
      "The title is too long.",
    );
  });
});
