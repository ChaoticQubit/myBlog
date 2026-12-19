export type UnfinishedStatus = "exploring" | "paused" | "stopped" | "resumed" | "completed";

export type UnfinishedEntryProps = {
  slug: string;
  title: string;
  question: string;
  status: UnfinishedStatus;
  lastTouched: string;
  paragraphs: readonly string[];
  evidence: readonly string[];
  nextExperiment?: string;
  projectSlug?: string;
};

const STATUS_LABEL: Record<UnfinishedStatus, string> = {
  exploring: "Exploring",
  paused: "Paused",
  stopped: "Stopped",
  resumed: "Resumed",
  completed: "Completed",
};

const DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

function evidenceLabel(href: string): string {
  return href.startsWith("/") ? href : new URL(href).host;
}

/**
 * One entry on the unfinished shelf. It leads with the question, shows the
 * owner's editorial date apart from any repository activity, and links the
 * project page only when a project slug is given.
 */
export function UnfinishedEntry(props: UnfinishedEntryProps) {
  const day = props.lastTouched.slice(0, 10);
  const headingId = `unfinished-${props.slug}`;
  return (
    <article className="unfinished-entry" aria-labelledby={headingId}>
      <p className="unfinished-meta">
        <span className="unfinished-status" data-status={props.status}>
          {STATUS_LABEL[props.status]}
        </span>
        <span className="unfinished-date">
          Last touched (editorial date){" "}
          <time dateTime={day}>{DATE_FORMAT.format(new Date(`${day}T00:00:00Z`))}</time>
        </span>
      </p>
      <h2 id={headingId} className="unfinished-title">
        {props.title}
      </h2>
      <p className="unfinished-question">{props.question}</p>
      {props.paragraphs.map((paragraph) => (
        <p key={paragraph} className="unfinished-body">
          {paragraph}
        </p>
      ))}
      {props.nextExperiment ? (
        <p className="unfinished-next">
          <strong>Next experiment.</strong> {props.nextExperiment}
        </p>
      ) : null}
      {props.evidence.length > 0 ? (
        <ul className="unfinished-evidence" aria-label={`Evidence for ${props.title}`}>
          {props.evidence.map((href) => (
            <li key={href}>
              <a href={href}>{evidenceLabel(href)}</a>
            </li>
          ))}
        </ul>
      ) : null}
      {props.projectSlug ? (
        <p className="unfinished-project">
          <a href={`/projects/${props.projectSlug}`}>Read about the current project</a>
        </p>
      ) : null}
    </article>
  );
}
