import "./style.css";
import type { SiteFrame } from "@myblog/site/pages";
import { PersonaLauncher } from "@myblog/ui/PersonaLauncher";
import { SearchDialog } from "@myblog/ui/SearchDialog";
import { ThemeSwitch } from "@myblog/ui/ThemeSwitch";
import Link from "next/link";
import type { ReactNode } from "react";
import { templateInfo } from "../registry";
import type { Template } from "../template";
import { Article } from "./article";
import { Articles } from "./articles";
import { Home } from "./home";
import * as rest from "./rest";

function isActive(path: string, href: string): boolean {
  return href === "/" ? path === "/" : path === href || path.startsWith(`${href}/`);
}

function Frame({ site, children }: { site: SiteFrame; children: ReactNode }) {
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="site-header">
        <div className="page">
          <div className="bar">
            <Link className="brand" href="/">
              {site.name}
            </Link>
            <div className="controls">
              <nav aria-label="Primary">
                <ul className="nav-list">
                  {site.nav.map((link) => (
                    <li key={link.href}>
                      <Link
                        href={link.href}
                        aria-current={isActive(site.activePath, link.href) ? "page" : undefined}
                      >
                        {link.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </nav>
              {site.widgets.search ? <SearchDialog /> : null}
              <ThemeSwitch />
            </div>
          </div>
        </div>
      </header>
      <main id="main" className="page site-main">
        {children}
      </main>
      {site.widgets.chat ? <PersonaLauncher /> : null}
    </>
  );
}

export const template: Template = {
  ...templateInfo("margin-notes"),
  Frame,
  pages: {
    home: (data) => <Home data={data} />,
    articles: (data) => <Articles data={data} />,
    article: (data) => <Article data={data} />,
    projects: (data) => <rest.Projects data={data} />,
    project: (data) => <rest.Project data={data} />,
    shelf: (data) => <rest.Shelf data={data} />,
    unfinished: (data) => <rest.Unfinished data={data} />,
    about: (data) => <rest.About data={data} />,
    resume: (data) => <rest.Resume data={data} />,
    contact: (data) => <rest.Contact data={data} />,
    search: (data) => <rest.Search data={data} />,
    privacy: (data) => <rest.Privacy data={data} />,
    notFound: (data) => <rest.NotFound data={data} />,
  },
};
