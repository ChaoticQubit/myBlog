import type { PageData } from "@myblog/site/pages";
import { buildEngraving } from "@myblog/ui/lib/engraving";
import Link from "next/link";
import type { ReactNode } from "react";

type Data = PageData["home"];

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

type Slot = { key: keyof PageData["home"]["now"]; label: string; icon: ReactNode };

const SLOTS: readonly Slot[] = [
  {
    key: "book",
    label: "Reading",
    icon: (
      <path d="M4 5.5C6.5 4.5 9.5 4.5 12 6c2.5-1.5 5.5-1.5 8-.5v13c-2.5-1-5.5-1-8 .5-2.5-1.5-5.5-1.5-8-.5zM12 6v13.5" />
    ),
  },
  {
    key: "film",
    label: "Watching",
    icon: <path d="M4 5h16v14H4zM8 5v14M16 5v14M4 9h4M4 15h4M16 9h4M16 15h4" />,
  },
  {
    key: "game",
    label: "Playing",
    icon: (
      <path d="M7 8h10a4 4 0 0 1 4 4v1.5a2.5 2.5 0 0 1-4.4 1.6L15 13H9l-1.6 2.1A2.5 2.5 0 0 1 3 13.5V12a4 4 0 0 1 4-4zM8 10.5v3M6.5 12h3M16 11.5h.01M18 13h.01" />
    ),
  },
];

const DRAWING = buildEngraving();

/**
 * Decorative hatched mountain drawing with a sun and birds.
 * Colors come from theme tokens through CSS classes.
 */
function Landscape() {
  return (
    <svg
      className="landscape"
      viewBox="0 0 360 200"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <clipPath id="landscape-clip">
          <ellipse cx="180" cy="103" rx="161" ry="85" />
        </clipPath>
      </defs>
      <g clipPath="url(#landscape-clip)">
        <circle className="landscape-sun" cx="219" cy="68" r="42" />
        {DRAWING.sky.map((d) => (
          <path key={d} className="landscape-sky" d={d} strokeWidth=".75" />
        ))}
        {DRAWING.ridges.map((ridge) => (
          <g key={ridge.weight}>
            <path className="landscape-ridge" d={ridge.outline} strokeWidth=".85" />
            <path className="landscape-hatch" d={ridge.hatch} strokeWidth={ridge.weight} />
          </g>
        ))}
      </g>
      <path className="landscape-birds" d={DRAWING.birds} strokeWidth="1.4" />
    </svg>
  );
}

function IntroLinks({ links }: { links: Data["links"] }) {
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

function splitLastWord(title: string): [string, string] {
  const at = title.lastIndexOf(" ");
  return at < 0 ? ["", title] : [title.slice(0, at + 1), title.slice(at + 1)];
}

function Recent({ articles }: { articles: Data["articles"] }) {
  if (articles.length === 0) return null;
  return (
    <section className="essays" aria-labelledby="essays-heading">
      <div className="section-head">
        <h2 id="essays-heading">Essays</h2>
        <Link className="more-link" href="/writing">
          All writing
        </Link>
      </div>
      <ul className="essay-list">
        {articles.map((article) => {
          const { reference, date } = article;
          const tag = article.tags[0];
          const [head, last] = splitLastWord(article.title);
          return (
            <li key={article.slug} className="essay">
              <p className="essay-meta">
                {date ? <time dateTime={date.iso}>{date.label}</time> : null}
                {tag ? <span className="essay-tag">{tag}</span> : null}
              </p>
              <h3 className="essay-title">
                <Link className="essay-link" href={article.href}>
                  {reference ? head : article.title}
                  {reference ? <span className="keep">{last}</span> : null}
                </Link>
                {reference ? (
                  <>
                    {"\u2060"}
                    <sup className="reference">
                      <a
                        href={reference.href}
                        aria-label={`Project ${reference.number}, ${reference.label}`}
                      >
                        [{reference.number}]
                      </a>
                    </sup>
                  </>
                ) : null}
              </h3>
              <p className="essay-summary">{article.summary}</p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Projects({ projects }: { projects: Data["projects"] }) {
  if (projects.length === 0) return null;
  return (
    <section className="notes" aria-labelledby="projects-heading">
      <h2 id="projects-heading">Projects</h2>
      <ul className="note-list">
        {projects.map((project) => (
          <li key={project.slug} id={`project-${project.slug}`} className="note">
            <span className="note-number">[{project.number}]</span>
            <Link className="note-name" href={project.href}>
              {project.name}
            </Link>
            <p className="note-blurb">{project.blurb}</p>
          </li>
        ))}
      </ul>
      <Link className="more-link" href="/projects">
        Project index
      </Link>
    </section>
  );
}

function Shelf({ now }: { now: Data["now"] }) {
  const filled = SLOTS.filter((slot) => Boolean(now[slot.key]));
  if (filled.length === 0) return null;
  return (
    <section className="shelf" aria-labelledby="shelf-heading">
      <h2 id="shelf-heading">At the moment</h2>
      <ul className="shelf-list">
        {filled.map((slot) => (
          <li key={slot.key} className="shelf-item">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              focusable="false"
            >
              {slot.icon}
            </svg>
            <span className="shelf-label">{slot.label}</span>
            <em className="shelf-title">{now[slot.key]}</em>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Home({ data }: { data: Data }) {
  const { name, bio, links, articles, projects, now } = data;
  const hasMargin = projects.length > 0 || Object.values(now).some(Boolean);
  return (
    <div className="notebook">
      <section className="intro" aria-labelledby="name">
        <div className="intro-text">
          <h1 id="name" className="name">
            {name}
          </h1>
          {bio ? <p className="bio">{bio}</p> : null}
          <IntroLinks links={links} />
        </div>
        <div className="intro-art">
          <Landscape />
        </div>
      </section>
      {articles.length > 0 || hasMargin ? (
        <div className={articles.length > 0 ? "notebook-body" : "notebook-body solo"}>
          <Recent articles={articles} />
          {hasMargin ? (
            <aside className="margin" aria-label="Margin notes">
              <Projects projects={projects} />
              <Shelf now={now} />
            </aside>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
