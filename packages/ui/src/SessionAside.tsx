import Link from "next/link";

export type SessionSource = {
  label: string;
  path: string;
  lines?: { start: number; end: number };
  shortSha: string;
  fullSha: string;
  pinHref: string;
  commitHref: string;
  primary: boolean;
};

export type SessionAsideProps = {
  id: string;
  date?: string;
  project?: string;
  sources: readonly SessionSource[];
  book?: string;
  film?: string;
  game?: string;
  note?: string;
};

const DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "long",
  day: "numeric",
  timeZone: "UTC",
});

function formatDate(iso: string): string {
  return DATE_FORMAT.format(new Date(`${iso}T00:00:00Z`));
}

function lineLabel(lines: { start: number; end: number }): string {
  return lines.start === lines.end ? `Line ${lines.start}` : `Lines ${lines.start} to ${lines.end}`;
}

function Source({ source }: { source: SessionSource }) {
  return (
    <li className="session-source">
      <p className="session-source-label">{source.label}</p>
      <p>
        <code className="session-path">{source.path}</code>
        {source.lines ? <span className="session-lines">{lineLabel(source.lines)}</span> : null}
      </p>
      <p className="session-sha">
        Commit <code className="session-code">{source.shortSha}</code>
      </p>
      <details className="session-full-sha">
        <summary>Full commit SHA</summary>
        <code className="session-code">{source.fullSha}</code>
      </details>
      <p className="session-links">
        <a className="session-link" href={source.pinHref} rel="noopener noreferrer">
          {source.lines ? "Open these lines on GitHub" : "Open this file on GitHub"}
        </a>
        <a className="session-link" href={source.commitHref} rel="noopener noreferrer">
          Open the commit
        </a>
      </p>
    </li>
  );
}

/**
 * The margin of a pinned essay. It describes the essay as it was published,
 * never today's project or shelf, and says so.
 */
export function SessionAside({
  id,
  date,
  project,
  sources,
  book,
  film,
  game,
  note,
}: SessionAsideProps) {
  const ordered = [...sources].sort((a, b) => Number(b.primary) - Number(a.primary));
  const hasShelf = Boolean(book || film || game);
  return (
    <aside id={id} className="session-aside" aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`} className="session-heading">
        Saved with this essay
      </h2>
      <dl className="session-facts">
        {date ? (
          <div>
            <dt>Date</dt>
            <dd>
              <time dateTime={date}>{formatDate(date)}</time>
            </dd>
          </div>
        ) : null}
        {project ? (
          <div>
            <dt>Project</dt>
            <dd>{project}</dd>
          </div>
        ) : null}
      </dl>
      {ordered.length > 0 ? (
        <section aria-label="Pinned source">
          <ul className="session-sources">
            {ordered.map((source) => (
              <Source key={`${source.commitHref}${source.path}`} source={source} />
            ))}
          </ul>
        </section>
      ) : null}
      {hasShelf ? (
        <dl className="session-facts session-shelf">
          {book ? (
            <div>
              <dt>Book on the shelf</dt>
              <dd>{book}</dd>
            </div>
          ) : null}
          {film ? (
            <div>
              <dt>Film on the shelf</dt>
              <dd>{film}</dd>
            </div>
          ) : null}
          {game ? (
            <div>
              <dt>Game on the shelf</dt>
              <dd>{game}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}
      {note ? <p className="session-own-note">{note}</p> : null}
      <p className="session-note">
        {hasShelf
          ? "This describes the essay when it was published. The project and the shelf may have changed since. What was on the shelf then is not a source for this essay."
          : "This describes the essay when it was published. The project may have changed since."}
      </p>
      <p className="session-back">
        <Link className="session-link" href="/">
          Back to today
        </Link>
      </p>
    </aside>
  );
}
