import type { PageData, ShelfGroup, UnfinishedView } from "@myblog/site/pages";
import Link from "next/link";
import { Anchor, Comments, Document, LinkList } from "./parts";

export function Projects({ data }: { data: PageData["projects"] }) {
  return (
    <article className="reading">
      <header className="reading-head">
        <h1 className="reading-title">Projects</h1>
      </header>
      {data.projects.length === 0 ? (
        <p>No public projects yet.</p>
      ) : (
        <ul className="note-list">
          {data.projects.map((project) => (
            <li key={project.slug} className="note">
              <Link className="note-name" href={project.href}>
                {project.title}
              </Link>
              {project.summary ? <p className="note-blurb">{project.summary}</p> : null}
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

export function Project({ data }: { data: PageData["project"] }) {
  const { title, summary, facts, paragraphs, links, comments } = data;
  return (
    <article className="reading">
      <header className="reading-head">
        <h1 className="reading-title">{title}</h1>
        {summary ? <p className="reading-summary">{summary}</p> : null}
        {facts.length > 0 ? <p>{facts.join(" · ")}</p> : null}
      </header>
      {paragraphs.map((paragraph) => (
        <p key={paragraph}>{paragraph}</p>
      ))}
      <LinkList links={links} />
      <Comments open={comments} />
    </article>
  );
}

function Shelved({ group }: { group: ShelfGroup }) {
  const id = `shelf-${group.kind}`;
  return (
    <section className="shelf-log" aria-labelledby={id}>
      <h2 id={id} className="shelf-log-heading">
        {group.heading}
      </h2>
      <ul className="shelf-log-list">
        {group.entries.map(({ title, creator, href, note, span }) => (
          <li key={`${title} ${creator} ${span}`} className="shelf-log-item">
            <span className="shelf-log-title">
              {href ? <Anchor link={{ label: title, href }} /> : title}
            </span>
            {creator ? <span className="shelf-log-creator">{creator}</span> : null}
            <span className="shelf-log-when">{span}</span>
            {note ? <p className="shelf-log-note">{note}</p> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Shelf({ data }: { data: PageData["shelf"] }) {
  return (
    <article className="reading">
      <header className="reading-head">
        <h1 className="reading-title">Shelf</h1>
      </header>
      {data.groups.length === 0 ? <p>Nothing on the shelf yet.</p> : null}
      {data.groups.map((group) => (
        <Shelved key={group.kind} group={group} />
      ))}
    </article>
  );
}

function Entry({ entry }: { entry: UnfinishedView }) {
  const { slug, title, question, status, statusLabel, lastTouched } = entry;
  const { body, nextExperiment, evidence, projectHref } = entry;
  const headingId = `unfinished-${slug}`;
  return (
    <article className="unfinished-entry" aria-labelledby={headingId}>
      <p className="unfinished-meta">
        <span className="unfinished-status" data-status={status}>
          {statusLabel}
        </span>
        <span className="unfinished-date">
          {"Last touched (editorial date)"}{" "}
          <time dateTime={lastTouched.iso}>{lastTouched.label}</time>
        </span>
      </p>
      <h2 id={headingId} className="unfinished-title">
        {title}
      </h2>
      <p className="unfinished-question">{question}</p>
      {body.doc.blocks.length > 0 ? (
        <div className="prose unfinished-body">
          <Document body={body} />
        </div>
      ) : null}
      {nextExperiment ? (
        <p className="unfinished-next">
          <strong>Next experiment.</strong> {nextExperiment}
        </p>
      ) : null}
      {evidence.length > 0 ? (
        <ul className="unfinished-evidence" aria-label={`Evidence for ${title}`}>
          {evidence.map((link) => (
            <li key={link.href}>
              <Anchor link={link} />
            </li>
          ))}
        </ul>
      ) : null}
      {projectHref ? (
        <p className="unfinished-project">
          <Anchor link={{ label: "Read about the current project", href: projectHref }} />
        </p>
      ) : null}
    </article>
  );
}

export function Unfinished({ data }: { data: PageData["unfinished"] }) {
  return (
    <section aria-labelledby="unfinished-heading">
      <h1 id="unfinished-heading" className="reading-title">
        Unfinished
      </h1>
      <p className="unfinished-intro">
        Work I chose to share before it was done. Dates here are written by me, not read from
        GitHub.
      </p>
      {data.entries.length === 0 ? <p>Nothing is shared here yet.</p> : null}
      {data.entries.map((entry) => (
        <Entry key={entry.slug} entry={entry} />
      ))}
    </section>
  );
}
