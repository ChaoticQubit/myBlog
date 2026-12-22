import { describe, expect, test } from "bun:test";
import type { Live } from "./diff";
import type { Snapshot } from "./kinds";
import { itemStates } from "./states";

const contact = (id: string, label = id): Snapshot => ({
  kind: "contact",
  id,
  data: { kind: "web", label, url: "https://example.com", order: 0 },
});
const live = (item: Snapshot): Live => ({ ...item, hash: "0".repeat(64) });

describe("itemStates", () => {
  const stateOf = itemStates(
    "contact",
    [contact("same"), contact("changed", "after"), contact("added")],
    [live(contact("same")), live(contact("changed", "before")), live(contact("gone"))],
  );

  test("tells apart what visitors see, what waits and what leaves", () => {
    expect(["same", "changed", "added", "gone"].map(stateOf)).toEqual([
      "live",
      "edited",
      "new",
      "leaving",
    ]);
  });

  test("calls an item in neither copy hidden", () => {
    expect(stateOf("private")).toBe("hidden");
  });

  test("keeps kinds with the same id apart", () => {
    expect(itemStates("shelf", [contact("same")], [live(contact("same"))])("same")).toBe("hidden");
  });

  test("says when an item cannot be read, live or not", () => {
    const broken = [
      { kind: "contact", id: "gone" },
      { kind: "contact", id: "never" },
    ] as const;
    const read = itemStates("contact", [], [live(contact("gone"))], broken);
    expect([read("gone"), read("never")]).toEqual(["unreadable", "unreadable"]);
  });
});
