import Link from "next/link";
import { referenceNumber } from "./lib/numbering";

export type Essay = {
  slug: string;
  title: string;
  summary: string;
  date: string;
  tag?: string;
  projectSlug?: string;
};

export type ReferenceTarget = { slug: string; name: string };

type Props = {
  essays: readonly Essay[];
  numbers: ReadonlyMap<string, number>;
  targets: readonly ReferenceTarget[];
};

const DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

function formatDate(iso: string): string {
  return DATE_FORMAT.format(new Date(`${iso}T00:00:00Z`));
}

function splitLastWord(title: string): [string, string] {
  const at = title.lastIndexOf(" ");
  return at < 0 ? ["", title] : [title.slice(0, at + 1), title.slice(at + 1)];
}

/**
 * The recent essays list. A title shows a superscript reference only when
 * its project is one of the numbered notes. The reference is its own link.
 */
export function EssayList({ essays, numbers, targets }: Props) {
  if (essays.length === 0) return null;
  return (
    <section className="essays" aria-labelledby="essays-heading">
      <div className="section-head">
        <h2 id="essays-heading">Essays</h2>
        <Link className="more-link" href="/writing">
          All writing
        </Link>
      </div>
      <ul className="essay-list">
        {essays.map((essay) => {
          const number = referenceNumber(numbers, essay.projectSlug);
          const target = targets.find((t) => t.slug === essay.projectSlug);
          const [head, last] = splitLastWord(essay.title);
          const referenced = number !== undefined && target !== undefined;
          return (
            <li key={essay.slug} className="essay">
              <p className="essay-meta">
                <time dateTime={essay.date}>{formatDate(essay.date)}</time>
                {essay.tag ? <span className="essay-tag">{essay.tag}</span> : null}
              </p>
              <h3 className="essay-title">
                <Link className="essay-link" href={`/writing/${essay.slug}`}>
                  {referenced ? head : essay.title}
                  {referenced ? <span className="keep">{last}</span> : null}
                </Link>
                {number !== undefined && target ? (
                  <>
                    {"\u2060"}
                    <sup className="reference">
                      <a
                        href={`#project-${target.slug}`}
                        aria-label={`Project ${number}, ${target.name}`}
                      >
                        [{number}]
                      </a>
                    </sup>
                  </>
                ) : null}
              </h3>
              <p className="essay-summary">{essay.summary}</p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
