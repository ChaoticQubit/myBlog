import type { ShelfEntry, ShelfKind } from "./lib/shelf";
import { SHELF_KINDS } from "./lib/shelf";

const HEADINGS: Record<ShelfKind, string> = {
  book: "Reading",
  film: "Watching",
  game: "Playing",
};

function span(entry: ShelfEntry): string {
  if (entry.finishedOn !== null) {
    return entry.startedOn !== null
      ? `${entry.startedOn} to ${entry.finishedOn}`
      : `Finished ${entry.finishedOn}`;
  }
  return entry.startedOn !== null ? `Since ${entry.startedOn}` : "Now";
}

/**
 * The public media log, grouped by kind in the order given. Every field renders as text;
 * a link appears only for an `https:` URL.
 */
export function ShelfLog({ entries }: { entries: readonly ShelfEntry[] }) {
  const groups = SHELF_KINDS.map((kind) => ({
    kind,
    items: entries.filter((entry) => entry.kind === kind),
  })).filter((group) => group.items.length > 0);
  if (groups.length === 0) return <p>Nothing on the shelf yet.</p>;
  return (
    <>
      {groups.map((group) => (
        <section key={group.kind} className="shelf-log" aria-labelledby={`shelf-${group.kind}`}>
          <h2 id={`shelf-${group.kind}`} className="shelf-log-heading">
            {HEADINGS[group.kind]}
          </h2>
          <ul className="shelf-log-list">
            {group.items.map((entry) => (
              <li key={entry.id} className="shelf-log-item">
                <span className="shelf-log-title">
                  {entry.url?.startsWith("https://") ? (
                    <a href={entry.url} rel="noopener noreferrer">
                      {entry.title}
                    </a>
                  ) : (
                    entry.title
                  )}
                </span>
                {entry.creator !== null ? (
                  <span className="shelf-log-creator">{entry.creator}</span>
                ) : null}
                <span className="shelf-log-when">{span(entry)}</span>
                {entry.note !== null ? <p className="shelf-log-note">{entry.note}</p> : null}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
