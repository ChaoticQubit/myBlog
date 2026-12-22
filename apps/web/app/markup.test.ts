import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROUTE_FILE = /(^|\/)(page|layout|not-found|error|loading|template|default)\.tsx?$/;
const PAGE_IMPORTS = new Set([
  "@myblog/site/pages/site",
  "@myblog/site/pages/views",
  "next",
  "next/navigation",
]);
const LAYOUT_IMPORTS = new Set([...PAGE_IMPORTS, "@myblog/ui/lib/theme-bootstrap", "react"]);
const HELPERS = /^(\.\.\/)+lib\/(view|site-data)$/;
const ACCENT = /^(\.\.\/)+\.site\/accent\.css$/;
const DOCUMENT_TAGS = new Set(["html", "head", "body", "script"]);

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g;
const ELEMENT = /createElement\(\s*("[^"]*"|[\w$.]+)/g;
const jsx = new Bun.Transpiler({
  loader: "tsx",
  tsconfig: { compilerOptions: { jsx: "react" } },
});

/**
 * What a route file holds that only a template may: markup, class names or a source of content.
 */
function problemsOf(file: string, source: string): string[] {
  const layout = file === "layout.tsx";
  const allowed = layout ? LAYOUT_IMPORTS : PAGE_IMPORTS;
  const imports = [...source.matchAll(IMPORT)]
    .map((match) => match[1] as string)
    .filter((from) => !(allowed.has(from) || HELPERS.test(from) || (layout && ACCENT.test(from))))
    .map((from) => `imports ${from}`);
  const elements = [...jsx.transformSync(source).matchAll(ELEMENT)]
    .map((match) => (match[1] as string).replaceAll('"', ""))
    .filter((tag) => !(layout && DOCUMENT_TAGS.has(tag)))
    .map((tag) => `renders <${tag}>`);
  const classes = /\bclassName\b/.test(source) ? ["sets a class"] : [];
  return [...imports, ...elements, ...classes];
}

const routes = (readdirSync(import.meta.dir, { recursive: true }) as string[])
  .filter((file) => ROUTE_FILE.test(file))
  .sort();

const PENDING = new Set([
  "projects/[slug]/page.tsx",
  "projects/page.tsx",
  "shelf/page.tsx",
  "unfinished/page.tsx",
  "writing/[slug]/page.tsx",
  "writing/by/[...filter]/page.tsx",
  "writing/page.tsx",
]);

describe("route files hold no markup and read no content", () => {
  test("the rule sees what it must refuse", () => {
    const bad =
      'import { loadEssays } from "@myblog/content/load";\nexport default () => <p className="a" />;';
    expect(problemsOf("x/page.tsx", bad)).toEqual([
      "imports @myblog/content/load",
      "renders <p>",
      "sets a class",
    ]);
    expect(problemsOf("x/page.tsx", "export default () => <></>;")).toEqual([
      "renders <React.Fragment>",
    ]);
    expect(problemsOf("x/page.tsx", 'const { x } = await import("node:fs");')).toEqual([
      "imports node:fs",
    ]);
    expect(problemsOf("layout.tsx", "export default () => <body><main /></body>;")).toEqual([
      "renders <main>",
    ]);
  });

  test("finds the route files", () => {
    expect(routes).toContain("page.tsx");
    expect(routes).toContain("layout.tsx");
    expect(routes).toContain("not-found.tsx");
    expect(routes.filter((file) => PENDING.has(file)).length).toBe(PENDING.size);
  });

  test.each(routes.filter((file) => !PENDING.has(file)))("%s", (file) => {
    expect(problemsOf(file, readFileSync(join(import.meta.dir, file), "utf8"))).toEqual([]);
  });
});
