import "./style.css";
import "./pages.css";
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
import { Project, Projects, Shelf, Unfinished } from "./collections";
import { Home } from "./home";
import { About, Contact, Resume } from "./profile";
import { NotFound, Privacy, Search } from "./utility";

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
              <ThemeSwitch opens={site.colorMode} />
            </div>
          </div>
        </div>
      </header>
      <main id="main" className="page site-main">
        {children}
      </main>
      {site.widgets.chat ? <PersonaLauncher opener={site.widgets.chat.opener} /> : null}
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
    projects: (data) => <Projects data={data} />,
    project: (data) => <Project data={data} />,
    shelf: (data) => <Shelf data={data} />,
    unfinished: (data) => <Unfinished data={data} />,
    about: (data) => <About data={data} />,
    resume: (data) => <Resume data={data} />,
    contact: (data) => <Contact data={data} />,
    search: () => <Search />,
    privacy: (data) => <Privacy data={data} />,
    notFound: (data) => <NotFound data={data} />,
  },
};
