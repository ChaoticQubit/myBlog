import { type DocNote, DocView } from "@myblog/blocks/render";
import type {
  History,
  PageData,
  ResolvedNote,
  Session,
  SessionSource,
  UpdateEntry,
} from "@myblog/site/pages";
import { FocusToggle } from "@myblog/ui/FocusToggle";
import { FootnoteLayer, type NoteView } from "@myblog/ui/Footnote";
import Link from "next/link";
import { Comments } from "./parts";

const ARTICLE_ID = "essay";
const SESSION_ID = "session";

const PREVIOUS_LABEL = {
  correction: "What the essay said",
  judgement: "What I thought then",
} as const;

const CURRENT_LABEL = {
  correction: "What it should say",
  judgement: "What I think now",
} as const;

/**
 * A note with no text of its own is listed by its label, followed by an empty
 * strike. The style sheet finds that mark so the open panel prints the label once.
 */
function listed(note: ResolvedNote): DocNote {
  if (note.kind === "text" || note.content) return note;
  const label = note.kind === "source" ? note.label : note.title;
  return {
    id: note.id,
    number: note.number,
    content: [
      { type: "text", text: label },
      { type: "text", text: "", marks: ["strike"] },
    ],
  };
}

function detailed(note: ResolvedNote): NoteView[] {
  return note.kind === "text" ? [] : [note];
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

function Aside({ session }: { session: Session }) {
  const { date, project, sources, book, film, game, note } = session;
  const hasShelf = Boolean(book || film || game);
  const shelf = [
    ["Book on the shelf", book],
    ["Film on the shelf", film],
    ["Game on the shelf", game],
  ] as const;
  return (
    <aside id={SESSION_ID} className="session-aside" aria-labelledby={`${SESSION_ID}-heading`}>
      <h2 id={`${SESSION_ID}-heading`} className="session-heading">
        Saved with this essay
      </h2>
      <dl className="session-facts">
        {date ? (
          <div>
            <dt>Date</dt>
            <dd>
              <time dateTime={date.iso}>{date.label}</time>
            </dd>
          </div>
        ) : null}
        {project ? (
          <div>
            <dt>Project</dt>
            <dd>{project.label}</dd>
          </div>
        ) : null}
      </dl>
      {sources.length > 0 ? (
        <section aria-label="Pinned source">
          <ul className="session-sources">
            {sources.map((source) => (
              <Source key={`${source.commitHref}${source.path}`} source={source} />
            ))}
          </ul>
        </section>
      ) : null}
      {hasShelf ? (
        <dl className="session-facts session-shelf">
          {shelf.map(([label, title]) =>
            title ? (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{title}</dd>
              </div>
            ) : null,
          )}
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

function Notice({ history }: { history: History }) {
  const count = history.entries.length;
  return (
    <p className="update-notice">
      Changed since publication: {count === 1 ? "1 update" : `${count} updates`}, the latest on{" "}
      <time dateTime={history.latest.iso}>{history.latest.label}</time>.{" "}
      <a className="update-notice-link" href={`#${history.id}`}>
        Read what changed
      </a>
    </p>
  );
}

function Change({ entry }: { entry: UpdateEntry }) {
  return (
    <li id={entry.anchor} className="update-item" data-update-type={entry.kind}>
      <p className="update-meta">
        <span className="update-label">{entry.label}</span>
        <time dateTime={entry.date.iso}>{entry.date.label}</time>
      </p>
      <dl className="update-body">
        <dt>{PREVIOUS_LABEL[entry.kind]}</dt>
        <dd className="update-previous">{entry.previous}</dd>
        <dt>{CURRENT_LABEL[entry.kind]}</dt>
        <dd className="update-current">{entry.current}</dd>
        <dt>Why</dt>
        <dd>{entry.reason}</dd>
      </dl>
      {entry.links.length > 0 ? (
        <ul className="update-links">
          {entry.links.map((href) => (
            <li key={href}>
              <a href={href} rel={href.startsWith("https://") ? "noopener noreferrer" : undefined}>
                {href}
              </a>
            </li>
          ))}
        </ul>
      ) : null}
      {entry.passage ? (
        <p className="update-passage">
          <a href={entry.passage.href}>Back to the passage: {entry.passage.title}</a>
        </p>
      ) : (
        <p className="update-passage">About the essay as a whole.</p>
      )}
    </li>
  );
}

function Changes({ history }: { history: History }) {
  return (
    <section id={history.id} className="update-history" aria-labelledby={`${history.id}-heading`}>
      <h2 id={`${history.id}-heading`} className="update-history-title">
        Changes of mind
      </h2>
      <p className="update-history-note">
        Oldest first. The text above stays as it was written; each entry says what changed.
      </p>
      <ol className="update-list">
        {history.entries.map((entry) => (
          <Change key={entry.id} entry={entry} />
        ))}
      </ol>
    </section>
  );
}

/**
 * One article page. The margin, its jump link and the focus toggle appear only
 * when there is something to put there, so a plain essay is a single column.
 */
export function Article({ data }: { data: PageData["article"] }) {
  const { title, date, summary, body, notes, session, history } = data;
  return (
    <article id={ARTICLE_ID} className="reading" data-focus="context">
      <header className="reading-head">
        <h1 className="reading-title">{title}</h1>
        {date ? (
          <p className="reading-date">
            <time dateTime={date.iso}>{date.label}</time>
          </p>
        ) : null}
        <p className="reading-summary">{summary}</p>
        {history ? <Notice history={history} /> : null}
        {session ? (
          <div className="reading-tools">
            <a className="session-jump" href={`#${SESSION_ID}`}>
              Sources and session
            </a>
            <FocusToggle targetId={ARTICLE_ID} asideId={SESSION_ID} />
          </div>
        ) : null}
      </header>
      <div className={session ? "reading-layout" : "reading-layout reading-solo"}>
        <div className="reading-body prose">
          <div className="prose-html">
            <DocView
              doc={body.doc}
              outline={body.outline}
              images={body.images}
              highlights={body.highlights}
              notes={notes.map(listed)}
              updates={history?.entries ?? []}
              eagerFirstImage
            />
          </div>
          <FootnoteLayer rootId={ARTICLE_ID} notes={notes.flatMap(detailed)} />
        </div>
        {session ? <Aside session={session} /> : null}
      </div>
      {history ? <Changes history={history} /> : null}
      <Comments open={data.comments} />
    </article>
  );
}
