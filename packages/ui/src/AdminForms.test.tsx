import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { HealthPanel } from "./HealthPanel";
import { unlabelledControls } from "./lib/label-check";
import { PersonaEditor } from "./PersonaEditor";

const fact = {
  id: 1,
  label: "Sample fact",
  body: "Synthetic.",
  source: null,
  effectiveFrom: null,
  effectiveTo: null,
  expiresOn: null,
  status: "private" as const,
  generation: 1,
  version: "v",
};
const screens: Record<string, string> = {
  persona: renderToStaticMarkup(
    <PersonaEditor
      draft={{ id: 1, voice: "v", styleExamples: [], boundaries: "", version: "v" }}
      published={null}
      facts={[fact]}
      aiEnabled={false}
      displayedTarget="local"
      saveAction="/persona/save"
    />,
  ),
  health: renderToStaticMarkup(<HealthPanel items={[]} />),
};

describe("admin screens", () => {
  for (const [name, html] of Object.entries(screens)) {
    test(`${name}: every control has a visible label tied by for and id`, () => {
      expect(unlabelledControls(html)).toEqual([]);
    });
  }

  test("each screen starts with one sentence saying what it controls", () => {
    for (const name of ["persona", "health"]) {
      expect(screens[name]).toContain('class="page-intro"');
    }
  });

  test("the awkward fields explain themselves", () => {
    expect(screens.persona).toContain("Tick to let the chat use this fact.");
  });
});
