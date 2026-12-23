import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DataPanel } from "./DataScreen";

const drawn = (props: Parameters<typeof DataPanel>[0]) =>
  renderToStaticMarkup(<DataPanel {...props} />);

describe("the data tab", () => {
  test("offers the download, the backup and the earlier versions", () => {
    const html = drawn({ lastBackup: null });
    expect(html).toContain('action="/settings/download"');
    expect(html).toContain('action="/settings/backup"');
    expect(html).toContain('href="/live#earlier"');
    expect(html).toContain("No backup yet.");
    expect(html).not.toContain("night");
  });

  test("says when the last backup was made", () => {
    const html = drawn({ lastBackup: "2026-01-02T03:04:05.000Z" });
    expect(html).toContain('dateTime="2026-01-02T03:04:05.000Z"');
    expect(html).toContain("2 January 2026");
  });

  test("says how a press ended, and nothing for a word it does not know", () => {
    expect(drawn({ lastBackup: null, backup: "done" })).toContain("The backup is made.");
    expect(drawn({ lastBackup: null, backup: "not-running" })).toContain("is not running");
    expect(drawn({ lastBackup: null, download: "too-large" })).toContain('role="alert"');
    expect(drawn({ lastBackup: null, backup: "constructor" })).not.toContain("adm-notice");
  });
});
