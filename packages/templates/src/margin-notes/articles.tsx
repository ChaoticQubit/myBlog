import type { ArticleSummary, FilterLink, PageData } from "@myblog/site/pages";
import Link from "next/link";

function Filters({ name, links }: { name: string; links: readonly FilterLink[] }) {
  return (
    <nav className="filter-bar" aria-label={`Filter by ${name.toLowerCase()}`}>
      <p className="filter-label">{name}</p>
      <ul className="filter-list">
        {links.map((link) => (
          <li key={link.label}>
            <Link
              className="filter-link"
              href={link.href}
              aria-current={link.current ? "true" : undefined}
            >
              {link.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function Entry({ article }: { article: ArticleSummary }) {
  const { date, tags } = article;
  return (
    <li className="essay">
      <p className="essay-meta">
        {date ? <time dateTime={date.iso}>{date.label}</time> : null}
        {tags.length > 0 ? <span className="essay-tag">{tags.join(", ")}</span> : null}
      </p>
      <h3 className="essay-title">
        <Link className="essay-link" href={article.href}>
          {article.title}
        </Link>
      </h3>
      <p className="essay-summary">{article.summary}</p>
    </li>
  );
}

/**
 * The writing index for one filter. The heading stays "Writing" on every filter;
 * the filtered title in the data names the document, not the page.
 */
export function Articles({ data }: { data: PageData["articles"] }) {
  return (
    <section className="writing-index" aria-labelledby="writing-heading">
      <h1 id="writing-heading" className="reading-title">
        Writing
      </h1>
      <Filters name="Topic" links={data.topics} />
      <Filters name="Year" links={data.years} />
      {data.groups.map((group) => (
        <section key={group.label} className="year-group" aria-labelledby={`year-${group.label}`}>
          <h2 id={`year-${group.label}`} className="year-heading">
            {group.label}
          </h2>
          <ul className="essay-list">
            {group.articles.map((article) => (
              <Entry key={article.slug} article={article} />
            ))}
          </ul>
        </section>
      ))}
    </section>
  );
}
