import { describe, expect, test } from "bun:test";
import { isPreviewVersion, previewAddress, sitePathIn } from "./preview";

describe("preview addresses", () => {
  test("a site path gets the version's prefix", () => {
    expect(previewAddress("changes", "/")).toBe("/preview/changes");
    expect(previewAddress("live", "/writing/first")).toBe("/preview/live/writing/first");
  });

  test("the site path comes back, so the other version can show the same page", () => {
    expect(sitePathIn("/preview/changes")).toBe("/");
    expect(sitePathIn("/preview/live/writing/first")).toBe("/writing/first");
    expect(sitePathIn("/preview/live/resume.pdf")).toBe("/resume.pdf");
  });

  test("an address outside the preview leads to the home page", () => {
    for (const path of ["/writing", "/preview", "/preview/other/writing", "about:blank"]) {
      expect([path, sitePathIn(path)]).toEqual([path, "/"]);
    }
  });

  test("only the two versions are versions", () => {
    expect(isPreviewVersion("changes")).toBe(true);
    expect(isPreviewVersion("constructor")).toBe(false);
  });
});
