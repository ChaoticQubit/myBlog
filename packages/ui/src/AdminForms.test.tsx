import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { EssayEditor, PinPicker } from "./EssayEditor";
import { HealthPanel } from "./HealthPanel";
import { unlabelledControls } from "./lib/label-check";
import { PersonaEditor } from "./PersonaEditor";
import { ProjectCurator } from "./ProjectCurator";
import { ShelfEditor } from "./ShelfEditor";

const media = {
  id: 1,
  kind: "book" as const,
  title: "Sample book",
  creator: null,
  url: null,
  note: null,
  startedOn: null,
  finishedOn: null,
  position: 0,
  hidden: true,
  version: "v",
};
const project = {
  id: 1,
  slug: "sample-repo",
  position: 0,
  hidden: true,
  featured: false,
  titleOverride: null,
  summaryOverride: null,
  repoName: "sample-repo",
  repoDescription: null,
  repoUrl: "https://github.com/sample-person/sample-repo",
  visibility: "public",
  lastVerifiedAt: null,
};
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
const values = {
  title: "",
  slug: "",
  summary: "",
  tags: "",
  status: "draft",
  date: "",
  extra: "",
  body: "",
};

const screens: Record<string, string> = {
  shelf: renderToStaticMarkup(
    <ShelfEditor entries={[media]} displayedTarget="local" saveAction="/shelf/save" />,
  ),
  projects: renderToStaticMarkup(
    <ProjectCurator
      projects={[project]}
      displayedTarget="local"
      syncAction="/projects/sync"
      curateAction="/projects/curate"
    />,
  ),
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
  essay: renderToStaticMarkup(
    <EssayEditor
      action="/writing/edit"
      displayedTarget="local"
      pageKey="new-0123456789abcdef"
      place="drafts"
      base="b"
      values={values}
    />,
  ),
  pins: renderToStaticMarkup(<PinPicker />),
  health: renderToStaticMarkup(<HealthPanel items={[]} />),
};

describe("admin screens", () => {
  for (const [name, html] of Object.entries(screens)) {
    test(`${name}: every control has a visible label tied by for and id`, () => {
      expect(unlabelledControls(html)).toEqual([]);
    });
  }

  test("each screen starts with one sentence saying what it controls", () => {
    for (const name of ["shelf", "projects", "persona", "health"]) {
      expect(screens[name]).toContain('class="page-intro"');
    }
  });

  test("the awkward fields explain themselves", () => {
    expect(screens.projects).toContain("Lists this project before the others on the home page.");
    expect(screens.persona).toContain("Tick to let the chat use this fact.");
    expect(screens.shelf).toContain("Leave empty while you are still on it");
  });
});
