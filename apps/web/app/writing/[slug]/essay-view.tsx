import { calendarDay, type EssayFrontMatter } from "@myblog/content/frontmatter";
import { commitUrl, pinUrl } from "@myblog/content/pin";
import { FocusToggle } from "@myblog/ui/FocusToggle";
import { SessionAside, type SessionSource } from "@myblog/ui/SessionAside";

const SHORT_SHA_LENGTH = 7;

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
  const date = front.date === undefined ? undefined : calendarDay(front.date);
  return (
    <article id="essay" className="reading" data-focus="context">
      <header className="reading-head">
        <h1 className="reading-title">{front.title}</h1>
        <p className="reading-summary">{front.summary}</p>
        {hasMargin ? (
          <div className="reading-tools">
            <a className="session-jump" href="#session">
              Sources and session
            </a>
            <FocusToggle targetId="essay" asideId="session" />
          </div>
        ) : date ? (
          <p className="reading-date">
            <time dateTime={date}>{date}</time>
          </p>
        ) : null}
      </header>
      <div className={hasMargin ? "reading-layout" : "reading-layout reading-solo"}>
        <div className="reading-body prose" dangerouslySetInnerHTML={{ __html: html }} />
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
