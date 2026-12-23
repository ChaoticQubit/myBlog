import type { PageData, PageName } from "../pages";
import { parseFilter } from "./site";
import type { Site } from "./views";
import * as views from "./views";

export type RoutedPage = {
  [P in PageName]: { readonly name: P; readonly data: PageData[P] };
}[PageName];

type Build = (site: Site, rest: readonly string[]) => RoutedPage | undefined;

const page = <P extends PageName>(
  name: P,
  data: PageData[P] | undefined,
): RoutedPage | undefined => (data === undefined ? undefined : ({ name, data } as RoutedPage));

const alone =
  <P extends PageName>(name: P, build: (site: Site) => PageData[P] | undefined): Build =>
  (site, rest) =>
    rest.length === 0 ? page(name, build(site)) : undefined;

function writing(site: Site, [first, ...rest]: readonly string[]): RoutedPage | undefined {
  if (first === undefined) return page("articles", views.articles(site));
  if (first !== "by") {
    return rest.length === 0 ? page("article", views.article(site, first)) : undefined;
  }
  const filter = parseFilter(rest);
  return filter ? page("articles", views.articles(site, filter)) : undefined;
}

function projects(site: Site, [slug, ...rest]: readonly string[]): RoutedPage | undefined {
  if (slug === undefined) return page("projects", views.projects(site));
  return rest.length === 0 ? page("project", views.project(site, slug)) : undefined;
}

const SECTIONS = new Map<string, Build>([
  ["", alone("home", views.home)],
  ["writing", writing],
  ["projects", projects],
  ["shelf", alone("shelf", views.shelf)],
  ["unfinished", alone("unfinished", views.unfinished)],
  ["about", alone("about", views.about)],
  ["resume", alone("resume", views.resume)],
  ["contact", alone("contact", views.contact)],
  ["search", alone("search", views.search)],
  ["privacy", alone("privacy", views.privacy)],
]);

/**
 * The page at one address of an opened site, for a server that draws pages by address instead of
 * by file. An address with nothing behind it gives the not-found page.
 */
export function pageAt(site: Site, path: string): RoutedPage {
  const [section = "", ...rest] = path.slice(1).split("/");
  const found = path.startsWith("/") ? SECTIONS.get(section)?.(site, rest) : undefined;
  return found ?? { name: "notFound", data: views.notFound(site) };
}
