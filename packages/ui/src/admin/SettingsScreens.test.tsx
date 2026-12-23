import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { FeaturesForm, SaveSlot } from "./SettingsScreens";

const row = { id: "shelf", title: "Shelf", description: "Books.", needs: [], needsAny: [] };

describe("the place for the save state", () => {
  test("says nothing before anything on the page has saved", () => {
    expect(renderToStaticMarkup(<SaveSlot />)).toBe("");
  });
});

describe("a feature switch", () => {
  const html = (empty: boolean) =>
    renderToStaticMarkup(
      <FeaturesForm
        rows={[{ ...row, empty }]}
        values={{ shelf: true }}
        version={null}
        hidden={false}
      />,
    );

  test("keeps the empty page warning short to see and whole to hear", () => {
    expect(html(true)).toContain("Empty page");
    expect(html(true)).toMatch(
      /class="adm-hidden">Nothing to show yet, so its page will be empty\.</,
    );
    expect(html(true)).toContain('aria-describedby="feature-shelf-about feature-shelf-note"');
    expect(html(false)).not.toContain("Empty page");
  });

  test("keeps On in the words a screen reader meets", () => {
    expect(html(false)).toMatch(/<span class="adm-state">On<\/span>/);
  });
});
