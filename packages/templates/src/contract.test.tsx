import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseDoc } from "@myblog/blocks/parse";
import { PAGE_NAMES, type PageData, type PageName } from "@myblog/site/pages";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { documentProblems, importProblems } from "./contract";
import { TEMPLATES } from "./registry";
import { EMPTY_SAMPLE, FULL_SAMPLE, fullSample, type Sample } from "./samples";
import type { Template } from "./template";

type Pages = Template["pages"];
type Rejected<T> = T extends Pages ? false : true;
type Misspelt = Omit<Pages, "home"> & { readonly hmoe: Pages["home"] };

const PAYLOAD = `<img src=x onerror="alert(1)">'&`;
const HOSTILE = fullSample((value) => `${value}${PAYLOAD}`);

const folders = readdirSync(import.meta.dir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

function render<P extends PageName>(template: Template, name: P, sample: Sample): string {
  const Page = template.pages[name] as (data: PageData[P]) => ReactNode;
  const { Frame } = template;
  return renderToStaticMarkup(
    <AppRouterContext.Provider value={{} as never}>
      <Frame site={sample.site}>
        <Page {...(sample.pages[name] as PageData[P] & object)} />
      </Frame>
    </AppRouterContext.Provider>,
  );
}

test("a missing or misspelt page does not compile", () => {
  const rejected: [Rejected<Omit<Pages, "notFound">>, Rejected<Misspelt>, Rejected<Pages>] = [
    true,
    true,
    false,
  ];
  expect(rejected).toEqual([true, true, false]);
});

test("every template type-checks", () => {
  const run = Bun.spawnSync(["bun", "run", "typecheck"], { cwd: join(import.meta.dir, "..") });
  expect(run.stdout.toString()).not.toContain("error TS");
  expect(run.exitCode).toBe(0);
}, 60_000);

test("every template folder is registered and every entry has a folder", () => {
  expect(folders).toEqual(TEMPLATES.map((entry) => entry.id).sort());
});

test.each([
  ["full", FULL_SAMPLE],
  ["empty", EMPTY_SAMPLE],
  ["hostile", HOSTILE],
])("every document of the %s sample is one the parser accepts", (_, sample) => {
  const { article, unfinished, about, privacy } = sample.pages;
  const bodies = [article.body, about.body, privacy.body, ...unfinished.entries.map((e) => e.body)];
  for (const body of bodies) {
    if (body) expect(parseDoc(body.doc)).toMatchObject({ ok: true });
  }
});

describe.each(TEMPLATES.map((entry) => [entry.id, entry] as const))("template %s", (id, info) => {
  const load = async () => ((await import(`./${id}/index.tsx`)) as { template: Template }).template;

  test("carries its registry entry", async () => {
    expect(await load()).toMatchObject({ ...info });
  });

  test("is declared as a Template, so the compiler checks every page", () => {
    const source = readFileSync(join(import.meta.dir, id, "index.tsx"), "utf8");
    expect(source).toContain("export const template: Template = {");
  });

  test.each(PAGE_NAMES)("renders %s as one sound document", async (name) => {
    const template = await load();
    for (const sample of [FULL_SAMPLE, EMPTY_SAMPLE, HOSTILE]) {
      expect(documentProblems(render(template, name, sample))).toEqual([]);
    }
  });

  test.each(PAGE_NAMES)("prints hostile strings on %s as text", async (name) => {
    const html = render(await load(), name, HOSTILE);
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=");
  });

  test("imports nothing from apps, the database or another template", () => {
    const files = readdirSync(join(import.meta.dir, id), { recursive: true, encoding: "utf8" })
      .filter((file) => /\.(ts|tsx|js|jsx|css)$/.test(file))
      .map((file) => `${id}/${file}`);
    expect(files).toContain(`${id}/index.tsx`);
    for (const file of files) {
      const source = readFileSync(join(import.meta.dir, file), "utf8");
      expect(importProblems(file, source)).toEqual([]);
    }
  });
});

const GOOD = `<a href="#main">Skip</a><nav aria-label="Site"></nav><main id="main"><h1>T</h1></main>`;

describe("documentProblems", () => {
  test("accepts a sound document", () => {
    expect(documentProblems(GOOD)).toEqual([]);
  });

  test.each([
    ["no main heading", GOOD.replace("<h1>T</h1>", ""), "expected one h1, found 0"],
    ["two main headings", `${GOOD}<h1>U</h1>`, "expected one h1, found 2"],
    ["no main", GOOD.replaceAll("main id", "div id"), "expected one main, found 0"],
    ["a repeated id", `${GOOD}<p id="main"></p>`, "duplicate id main"],
    ["no skip link", GOOD.replace(`<a href="#main">Skip</a>`, ""), "no skip link to main"],
    ["a skip link elsewhere", GOOD.replace("#main", "#gone"), "no skip link to main"],
    ["a later skip link", `<a href="/">Home</a>${GOOD}`, "no skip link to main"],
    ["an unlabelled nav", GOOD.replace(` aria-label="Site"`, ""), "no labelled nav"],
    ["a dangling nav label", GOOD.replace("aria-label=", "aria-labelledby="), "no labelled nav"],
  ])("reports %s", (_, html, problem) => {
    expect(documentProblems(html)).toContain(problem);
  });
});

describe("importProblems", () => {
  test("accepts its own files, the contract and shared packages", () => {
    const source = [
      `import "./style.css";`,
      `import { templateInfo } from "../registry";`,
      `import type { Template } from "../template";`,
      `import type { PageData } from "@myblog/site/pages";`,
      `import { DocView } from "@myblog/blocks/render";`,
    ].join("\n");
    expect(importProblems("plain/index.tsx", source)).toEqual([]);
  });

  test.each([
    `import x from "../../../../apps/web/lib/site";`,
    `import type { T } from "@myblog/db/schema";`,
    `export * from "@myblog/site/live";`,
    `const x = await import("../other/index");`,
    `import x from "@myblog/templates/other";`,
    `import x from "@myblog/active-template";`,
    `@import "../other/style.css";`,
  ])("refuses %s", (source) => {
    expect(importProblems("plain/index.tsx", source)).toHaveLength(1);
  });
});
