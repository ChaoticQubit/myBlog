import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { FeaturesForm, SaveSlot, saveSlot } from "./SettingsScreens";

const row = { id: "shelf", title: "Shelf", description: "Books.", needs: [], needsAny: [] };

describe("the place for the save state", () => {
  test("is found when the page offers it, and a page without it trips", () => {
    const found = {} as HTMLElement;
    expect(saveSlot(found)).toBe(found);
    expect(() => saveSlot(null)).toThrow("no place for the save state");
    expect(renderToStaticMarkup(<SaveSlot />)).toContain('class="adm-save"');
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
