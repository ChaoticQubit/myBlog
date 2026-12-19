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

function IntroLinks({ links }: { links: SiteLinks }) {
  const items = [
    { href: links.github, label: "GitHub", external: true },
    { href: links.linkedin, label: "LinkedIn", external: true },
    { href: links.contact, label: "Contact", external: false },
    { href: links.resume, label: "Résumé ↓", external: false, strong: true },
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
          <p className="bio">{bio}</p>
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
