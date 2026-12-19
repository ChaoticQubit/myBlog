import { describe, expect, test } from "bun:test";
import {
  deployNote,
  NOTICES,
  noticeQuery,
  noticeText,
  readNotice,
  redirectWithNotice,
  savedKey,
} from "./notice.ts";

describe("savedKey", () => {
  test("a local database save names the local preview", () => {
    expect(savedKey("database", "local", "local")).toBe("saved-database-local");
  });

  test("a prod save follows what the deploy did", () => {
    expect(savedKey("database", "prod", "scheduled")).toBe("saved-database-scheduled");
    expect(savedKey("database", "prod", "coalesced")).toBe("saved-database-scheduled");
    expect(savedKey("database", "prod", "failed")).toBe("saved-database-failed");
  });

  test("a file save and a live save have their own keys", () => {
    expect(savedKey("file", "local")).toBe("saved-file-local");
    expect(savedKey("file", "prod")).toBe("saved-file-prod");
    expect(savedKey("live", "prod")).toBe("saved-live-prod");
  });

  test("a prod database save without a deploy result trips the invariant", () => {
    expect(() => savedKey("database", "prod")).toThrow();
  });

  test("a target that is not resolved trips the invariant", () => {
    expect(() => savedKey("database", "invalid" as "local")).toThrow();
  });
});

describe("deployNote", () => {
  test("a started deploy and a failed one are reported, a local save says nothing", () => {
    expect(deployNote("scheduled")).toContain("starts automatically");
    expect(deployNote("coalesced")).toContain("starts automatically");
    expect(deployNote("failed")).toContain("could not be started");
    expect(deployNote("local")).toBeUndefined();
  });

  test("no saved notice says that saving does not start a deploy", () => {
    for (const text of Object.values(NOTICES)) expect(text).not.toContain("does not start");
  });

  test("a résumé activation carries the deploy note", () => {
    expect(noticeText("activated", deployNote("scheduled"), {})).toContain("starts automatically");
  });
});

describe("noticeText", () => {
  test("every saved text says when the public site shows the change", () => {
    for (const [key, text] of Object.entries(NOTICES)) {
      if (key.startsWith("saved-"))
        expect(text).toMatch(/next build|next deploy|next answer|publish/);
    }
  });

  test("the local preview on fixtures is said to show sample data", () => {
    const text = noticeText("saved-database-local", undefined, { MYBLOG_CONTENT: "fixtures" });
    expect(text).toContain("sample data (fixtures)");
    expect(text).toContain("scripts/preview.sh --real");
    expect(noticeText("saved-database-local", undefined, {})).not.toContain("sample data");
  });

  test("a prod save with a started deploy says the deploy starts automatically", () => {
    expect(noticeText("saved-database-scheduled", undefined, {})).toContain("starts automatically");
  });

  test("a failure carries its reason and an unknown key shows nothing", () => {
    expect(noticeText("failed", "the title is empty", {})).toBe("Not saved. the title is empty.");
    expect(noticeText("nope", undefined, {})).toBeUndefined();
    expect(noticeText("__proto__", undefined, {})).toBeUndefined();
  });

  test("a detail follows a saved text", () => {
    expect(noticeText("saved-live-local", "Draft.", {})).toEndWith("Draft.");
  });
});

describe("readNotice and redirectWithNotice", () => {
  test("round-trips a key and a detail through the query string", () => {
    const query = noticeQuery("failed", "bad & worse");
    const params = Object.fromEntries(new URLSearchParams(query));
    expect(readNotice(params, {})).toBe("Not saved. bad & worse.");
  });

  test("an unknown key in the query is refused", () => {
    expect(() => noticeQuery("nope")).toThrow();
    expect(readNotice({ status: "nope" }, {})).toBeUndefined();
  });

  test("the redirect returns to the form's page and never to a save route", () => {
    const post = (referer: string) =>
      new Request("http://admin.localhost:4100/x/save", {
        method: "POST",
        headers: { referer, host: "admin.localhost:4100" },
      });
    const ok = redirectWithNotice(
      post("http://admin.localhost:4100/shelf"),
      "/shelf",
      "saved-live-local",
    );
    expect(ok.status).toBe(303);
    expect(ok.headers.get("location")).toBe("/shelf?status=saved-live-local");
    const fromSave = redirectWithNotice(
      post("http://admin.localhost:4100/profile/save"),
      "/profile",
      "saved-live-local",
    );
    expect(fromSave.headers.get("location")).toBe("/profile?status=saved-live-local");
  });
});
