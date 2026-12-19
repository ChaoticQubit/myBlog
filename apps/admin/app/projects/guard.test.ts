import { describe, expect, test } from "bun:test";
import type { Resolved } from "../../lib/target.ts";
import { gate } from "./guard.ts";

function form(displayed: string): FormData {
  const data = new FormData();
  data.set("displayedTarget", displayed);
  return data;
}

describe("the projects write gate", () => {
  test("the target is resolved once and compared with the displayed value", () => {
    let calls = 0;
    const resolve = (): Resolved => {
      calls += 1;
      return { target: calls === 1 ? "local" : "prod", url: "postgres://x" };
    };
    const result = gate(form("local"), resolve);
    expect(calls).toBe(1);
    expect("resolved" in result && result.resolved.target).toBe("local");
    const stale = gate(form("local"), resolve);
    expect(calls).toBe(2);
    expect("response" in stale && stale.response.status).toBe(409);
  });

  test("a missing or unknown displayed target is refused", () => {
    const resolve = (): Resolved => ({ target: "local", url: "postgres://x" });
    for (const shown of ["", "other", "LOCAL"]) {
      const result = gate(form(shown), resolve);
      expect("response" in result && result.response.status).toBe(400);
    }
  });

  test("an unresolvable target is refused, and only the page that showed invalid gets that far", () => {
    const resolve = (): Resolved => {
      throw new Error("not resolvable");
    };
    const stale = gate(form("local"), resolve);
    expect("response" in stale && stale.response.status).toBe(409);
    const same = gate(form("invalid"), resolve);
    expect("response" in same && same.response.status).toBe(400);
  });
});
