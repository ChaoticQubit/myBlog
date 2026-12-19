import { type Essay, EssayList } from "./EssayList";
import { Landscape } from "./Landscape";
import { numberProjects } from "./lib/numbering";
import { type Project, ProjectNotes } from "./ProjectNotes";
import { Shelf, type ShelfData } from "./Shelf";

export type SiteLinks = {
  github?: string;
  linkedin?: string;
  contact?: string;
  resume?: string;
};

export type NotebookProps = {
  name: string;
  bio: string;
  links: SiteLinks;
  essays: readonly Essay[];
  projects: readonly Project[];
  shelf: ShelfData;
};

const MAX_ESSAYS = 4;

const ICONS = {
  github: (
    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z" />
    </svg>
  ),
  linkedin: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M8 11v5M8 8v.01M12 16v-5M12 13a2 2 0 0 1 4 0v3" />
    </svg>
  ),
  contact: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m3 7 9 6 9-6" />
    </svg>
  ),
  resume: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />
    </svg>
  ),
} as const;

function IntroLinks({ links }: { links: SiteLinks }) {
  const items = [
    { href: links.github, label: "GitHub", icon: ICONS.github, external: true },
    { href: links.linkedin, label: "LinkedIn", icon: ICONS.linkedin, external: true },
    { href: links.contact, label: "Contact", icon: ICONS.contact, external: false },
    { href: links.resume, label: "Résumé", icon: ICONS.resume, external: false, strong: true },
  ].filter((item): item is typeof item & { href: string } => Boolean(item.href));
  if (items.length === 0) return null;
  return (
    <ul className="intro-links" aria-label="Elsewhere">
      {items.map((item) => (
        <li key={item.label}>
          <a
            href={item.href}
            className={item.strong ? "strong" : undefined}
            rel={item.external ? "noopener noreferrer" : undefined}
          >
            {item.icon}
            {item.label}
          </a>
        </li>
      ))}
    </ul>
  );
}

/**
 * The home page: introduction, landscape, recent essays, numbered project
 * notes and the shelf. One column on small screens, two on wide ones.
 */
export function Notebook({ name, bio, links, essays, projects, shelf }: NotebookProps) {
  const recent = [...essays].sort((a, b) => b.date.localeCompare(a.date)).slice(0, MAX_ESSAYS);
  const numbers = numberProjects(projects.map((project) => project.slug));
  const visible = projects.filter((project) => numbers.has(project.slug));
  const hasShelf = Object.values(shelf).some(Boolean);
  const hasBody = recent.length > 0 || visible.length > 0 || hasShelf;
  return (
    <div className="notebook">
      <section className="intro" aria-labelledby="name">
        <div className="intro-text">
          <h1 id="name" className="name">
            {name}
          </h1>
          {bio === "" ? null : <p className="bio">{bio}</p>}
          <IntroLinks links={links} />
        </div>
        <div className="intro-art">
          <Landscape />
        </div>
      </section>
      {hasBody ? (
        <div className={recent.length > 0 ? "notebook-body" : "notebook-body solo"}>
          <EssayList essays={recent} numbers={numbers} targets={visible} />
          {visible.length > 0 || hasShelf ? (
            <aside className="margin" aria-label="Margin notes">
              <ProjectNotes projects={visible} numbers={numbers} />
              <Shelf shelf={shelf} />
            </aside>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
