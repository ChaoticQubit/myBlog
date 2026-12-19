export type UpdateEntry = {
  id: string;
  anchor: string;
  type: "correction" | "judgement";
  label: string;
  date: string;
  dateLabel: string;
  previous: string;
  current: string;
  reason: string;
  links: readonly string[];
  passageHref?: string;
  passageTitle?: string;
};

export type UpdateNoticeProps = {
  count: number;
  latestDate: string;
  latestLabel: string;
  href: string;
};

/**
 * A short line under the essay summary telling the reader the essay changed
 * after it was published, with a plain link to the dated history below.
 */
export function UpdateNotice({ count, latestDate, latestLabel, href }: UpdateNoticeProps) {
  return (
    <p className="update-notice">
      Changed since publication: {count === 1 ? "1 update" : `${count} updates`}, the latest on{" "}
      <time dateTime={latestDate}>{latestLabel}</time>.{" "}
      <a className="update-notice-link" href={href}>
        Read what changed
      </a>
    </p>
  );
}

const PREVIOUS_LABEL = {
  correction: "What the essay said",
  judgement: "What I thought then",
} as const;

const CURRENT_LABEL = {
  correction: "What it should say",
  judgement: "What I think now",
} as const;

function isExternal(href: string): boolean {
  return href.startsWith("https://");
}

function Entry({ entry }: { entry: UpdateEntry }) {
  return (
    <li id={entry.anchor} className="update-item" data-update-type={entry.type}>
      <p className="update-meta">
        <span className="update-label">{entry.label}</span>
        <time dateTime={entry.date}>{entry.dateLabel}</time>
      </p>
      <dl className="update-body">
        <dt>{PREVIOUS_LABEL[entry.type]}</dt>
        <dd className="update-previous">{entry.previous}</dd>
        <dt>{CURRENT_LABEL[entry.type]}</dt>
        <dd className="update-current">{entry.current}</dd>
        <dt>Why</dt>
        <dd>{entry.reason}</dd>
      </dl>
      {entry.links.length > 0 ? (
        <ul className="update-links">
          {entry.links.map((href) => (
            <li key={href}>
              <a href={href} {...(isExternal(href) ? { rel: "noopener noreferrer" } : {})}>
                {href}
              </a>
            </li>
          ))}
        </ul>
      ) : null}
      {entry.passageHref ? (
        <p className="update-passage">
          <a href={entry.passageHref}>Back to the passage: {entry.passageTitle}</a>
        </p>
      ) : (
        <p className="update-passage">About the essay as a whole.</p>
      )}
    </li>
  );
}

/**
 * The dated history after the essay, oldest first. The original text above it
 * is never rewritten, so each entry says what it said and what it says now.
 */
export function UpdateHistory({ id, entries }: { id: string; entries: readonly UpdateEntry[] }) {
  if (entries.length === 0) return null;
  return (
    <section id={id} className="update-history" aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`} className="update-history-title">
        Changes of mind
      </h2>
      <p className="update-history-note">
        Oldest first. The text above stays as it was written; each entry says what changed.
      </p>
      <ol className="update-list">
        {entries.map((entry) => (
          <Entry key={entry.id} entry={entry} />
        ))}
      </ol>
    </section>
  );
}
