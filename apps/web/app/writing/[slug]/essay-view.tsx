import { footnoteIdsOf, resolveNotes } from "@myblog/content/footnotes";
import { calendarDay, type EssayFrontMatter } from "@myblog/content/frontmatter";
import { commitUrl, pinUrl } from "@myblog/content/pin";
import { FocusToggle } from "@myblog/ui/FocusToggle";
import { FootnoteLayer } from "@myblog/ui/Footnote";
import { SessionAside, type SessionSource } from "@myblog/ui/SessionAside";

const SHORT_SHA_LENGTH = 7;

const DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

/** Formats a calendar day such as 2026-12-12 as "Dec 12, 2026", in UTC. */
function formatDate(iso: string): string {
  return DATE_FORMAT.format(new Date(`${iso}T00:00:00Z`));
}

export type EssayViewProps = { front: EssayFrontMatter; html: string };

function toSources(front: EssayFrontMatter): SessionSource[] {
  return front.session.sources.map((pin) => ({
    label: pin.label,
    path: pin.path,
    ...(pin.lines ? { lines: pin.lines } : {}),
    shortSha: pin.commit.slice(0, SHORT_SHA_LENGTH),
    fullSha: pin.commit,
    pinHref: pinUrl(pin),
    commitHref: commitUrl(pin),
    primary: pin.primary,
  }));
}

/**
 * One essay page. The margin, its jump link and the focus toggle appear only
 * when the essay has something to put there, so a plain personal essay reads
 * as a single column with no empty sidebar.
 */
export function EssayView({ front, html }: EssayViewProps) {
  const { session } = front;
  const project = front.projects[0];
  const hasMargin =
    session.sources.length > 0 ||
    Boolean(session.book || session.film || session.game || session.note) ||
    project !== undefined;
  const notes = resolveNotes(front.notes, footnoteIdsOf(html), front.session.sources);
  const date = front.date === undefined ? undefined : calendarDay(front.date);
  return (
    <article id="essay" className="reading" data-focus="context">
      <header className="reading-head">
        <h1 className="reading-title">{front.title}</h1>
        {date ? (
          <p className="reading-date">
            <time dateTime={date}>{formatDate(date)}</time>
          </p>
        ) : null}
        <p className="reading-summary">{front.summary}</p>
        {hasMargin ? (
          <div className="reading-tools">
            <a className="session-jump" href="#session">
              Sources and session
            </a>
            <FocusToggle targetId="essay" asideId="session" />
          </div>
        ) : null}
      </header>
      <div className={hasMargin ? "reading-layout" : "reading-layout reading-solo"}>
        <div className="reading-body prose">
          <div className="prose-html" dangerouslySetInnerHTML={{ __html: html }} />
          <FootnoteLayer rootId="essay" notes={notes} />
        </div>
        {hasMargin ? (
          <SessionAside
            id="session"
            {...(date ? { date } : {})}
            {...(project ? { project } : {})}
            sources={toSources(front)}
            {...(session.book ? { book: session.book } : {})}
            {...(session.film ? { film: session.film } : {})}
            {...(session.game ? { game: session.game } : {})}
            {...(session.note ? { note: session.note } : {})}
          />
        ) : null}
      </div>
    </article>
  );
}
