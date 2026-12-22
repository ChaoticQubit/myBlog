import { dirname, join } from "node:path/posix";

/**
 * What a rendered Frame and page together get wrong as a document.
 */
export function documentProblems(html: string): string[] {
  const ids: string[] = [];
  const navs: { label: string | null; labelledBy: string | null }[] = [];
  let firstLink: string | null | undefined;
  let headings = 0;
  const mains: (string | null)[] = [];
  new HTMLRewriter()
    .on("*", {
      element(element) {
        const id = element.getAttribute("id");
        if (id !== null) ids.push(id);
        if (element.tagName === "h1") headings += 1;
        if (element.tagName === "main") mains.push(id);
        if (element.tagName === "a" && firstLink === undefined) {
          firstLink = element.getAttribute("href");
        }
        if (element.tagName === "nav") {
          navs.push({
            label: element.getAttribute("aria-label"),
            labelledBy: element.getAttribute("aria-labelledby"),
          });
        }
      },
    })
    .transform(html);

  const problems: string[] = [];
  if (headings !== 1) problems.push(`expected one h1, found ${headings}`);
  if (mains.length !== 1) problems.push(`expected one main, found ${mains.length}`);
  for (const id of new Set(ids.filter((id, index) => ids.indexOf(id) !== index))) {
    problems.push(`duplicate id ${id}`);
  }
  if (!mains[0] || firstLink !== `#${mains[0]}`) problems.push("no skip link to main");
  const labelled = navs.some(
    (nav) => Boolean(nav.label) || (nav.labelledBy !== null && ids.includes(nav.labelledBy)),
  );
  if (!labelled) problems.push("no labelled nav");
  return problems;
}

const SPECIFIER = /(?:\bfrom|\bimport|\brequire)\s*\(?\s*["']([^"']+)["']/g;
const BANNED = /^(?:apps\/|@myblog\/(?:db|web|admin|templates|active-template)(?:\/|$))/;
const DATABASE_SIDE = /^@myblog\/site\/(?!(?:pages|features|kinds)$)/;

/**
 * The imports a template file may not have. `file` is its path under src/.
 */
export function importProblems(file: string, source: string): string[] {
  const own = `${file.split("/")[0]}/`;
  return [...source.matchAll(SPECIFIER)]
    .map((match) => match[1] ?? "")
    .filter((specifier) => {
      if (!specifier.startsWith(".")) {
        return BANNED.test(specifier) || DATABASE_SIDE.test(specifier);
      }
      const target = join(dirname(file), specifier);
      return !target.startsWith(own) && target !== "registry" && target !== "template";
    })
    .map((specifier) => `${file} may not import ${specifier}`);
}
