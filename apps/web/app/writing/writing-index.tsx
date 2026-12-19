import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { calendarDay } from "@myblog/content/frontmatter";
import { type ContentSet, loadEssays } from "@myblog/content/load";
import Link from "next/link";

export type Entry = {
  slug: string;
  title: string;
  summary: string;
  date?: string;
  tags: readonly string[];
};

export type Filter = { topic?: string; year?: string };
export type Topic = { slug: string; label: string; count: number };
export type Index = { topics: Topic[]; years: string[] };

const YEAR = /^\d{4}$/;
const REPO_ROOT = join(process.cwd(), "..", "..");
const DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

let loaded: ContentSet | undefined;

/**
 * Every published essay, newest first, read through loadEssays. The set is
 * cached in a production build, where the content cannot change between pages.
 */
export function publishedEntries(): Entry[] {
  const options = { root: REPO_ROOT, env: process.env };
  if (process.env.NODE_ENV !== "production") return toEntries(loadEssays(options));
  loaded ??= loadEssays(options);
  return toEntries(loaded);
}

function toEntries(set: ContentSet): Entry[] {
  return set.published.map(({ front }) => ({
    slug: front.slug,
    title: front.title,
    summary: front.summary,
    ...(front.date === undefined ? {} : { date: calendarDay(front.date) }),
    tags: front.tags,
  }));
}

const PLAIN_SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** The form in which two tags count as one topic: NFKC, lower case, trimmed. */
export function normalizeTag(tag: string): string {
  return tag.normalize("NFKC").toLowerCase().trim();
}

/**
 * The URL segment of a tag, a pure function of that tag. A normalized tag
 * that is already a plain slug is its own slug; any other gets its ASCII
 * letters and digits plus 8 hex digits of its SHA-256, so no tag is empty.
 */
export function topicSlug(tag: string): string {
  const normalized = normalizeTag(tag);
  if (PLAIN_SLUG.test(normalized)) return normalized;
  const clean = normalized.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const hash = createHash("sha256").update(normalized).digest("hex").slice(0, 8);
  return `${clean.length > 0 ? clean : "t"}-${hash}`;
}

function yearOf(entry: Entry): string | undefined {
  return entry.date?.slice(0, 4);
}

/** Lists every topic (by slug) and every year (newest first) the entries use. */
export function buildIndex(entries: readonly Entry[]): Index {
  const topics = new Map<string, Topic>();
  const sources = new Map<string, string>();
  const years = new Set<string>();
  for (const entry of entries) {
    const year = yearOf(entry);
    if (year !== undefined) years.add(year);
    const own = new Set<string>();
    for (const tag of entry.tags) {
      const slug = topicSlug(tag);
      const normalized = normalizeTag(tag);
      const known = topics.get(slug);
      if (known === undefined) {
        topics.set(slug, { slug, label: tag, count: 0 });
        sources.set(slug, normalized);
      } else {
        assert(
          sources.get(slug) === normalized,
          `tags ${known.label} and ${tag} share the same topic slug`,
        );
      }
      assert(slug.length > 0, `tag ${JSON.stringify(tag)} has an empty topic slug`);
      if (!own.has(slug)) {
        own.add(slug);
        const topic = topics.get(slug);
        assert(topic !== undefined);
        topic.count += 1;
      }
    }
  }
  return {
    topics: [...topics.values()].sort((a, b) => (a.slug < b.slug ? -1 : 1)),
    years: [...years].sort().reverse(),
  };
}

/** Entries that carry the topic and fall in the year, whichever are set. */
export function filterEntries(entries: readonly Entry[], filter: Filter): Entry[] {
  return entries.filter(
    (entry) =>
      (filter.year === undefined || yearOf(entry) === filter.year) &&
      (filter.topic === undefined || entry.tags.some((tag) => topicSlug(tag) === filter.topic)),
  );
}

/** The route segments under /writing/by for a filter. */
export function filterSegments(filter: Filter): string[] {
  return [
    ...(filter.topic === undefined ? [] : ["topic", filter.topic]),
    ...(filter.year === undefined ? [] : ["year", filter.year]),
  ];
}

/** The prerendered path that shows a filter, or /writing for no filter. */
export function filterPath(filter: Filter): string {
  const segments = filterSegments(filter);
  return segments.length === 0 ? "/writing" : `/writing/by/${segments.join("/")}`;
}

/** Reads route segments back into a filter, or undefined when they are not one. */
export function parseFilter(segments: readonly string[]): Filter | undefined {
  const filter: Filter = {};
  let at = 0;
  if (segments[at] === "topic" && segments[at + 1] !== undefined) {
    filter.topic = segments[at + 1] as string;
    at += 2;
  }
  if (segments[at] === "year" && YEAR.test(segments[at + 1] ?? "")) {
    filter.year = segments[at + 1] as string;
    at += 2;
  }
  return at > 0 && at === segments.length ? filter : undefined;
}

/** Every non-empty filter: each topic, each year, and each pair that has an essay. */
export function allFilters(entries: readonly Entry[]): Filter[] {
  const { topics, years } = buildIndex(entries);
  const found: Filter[] = [];
  for (const topic of topics) found.push({ topic: topic.slug });
  for (const year of years) found.push({ year });
  for (const topic of topics) {
    for (const year of years) {
      if (filterEntries(entries, { topic: topic.slug, year }).length > 0) {
        found.push({ topic: topic.slug, year });
      }
    }
  }
  return found;
}

function groupByYear(entries: readonly Entry[]): { label: string; entries: Entry[] }[] {
  const groups = new Map<string, Entry[]>();
  for (const entry of entries) {
    const label = yearOf(entry) ?? "Undated";
    groups.set(label, [...(groups.get(label) ?? []), entry]);
  }
  const labels = [...groups.keys()].sort((a, b) => {
    if (a === "Undated" || b === "Undated") return a === "Undated" ? 1 : -1;
    return a < b ? 1 : -1;
  });
  return labels.map((label) => ({ label, entries: groups.get(label) ?? [] }));
}

function FilterLink({
  href,
  current,
  children,
}: {
  href: string;
  current: boolean;
  children: string;
}) {
  return (
    <li>
      <Link className="filter-link" href={href} aria-current={current ? "true" : undefined}>
        {children}
      </Link>
    </li>
  );
}

/**
 * The writing index for one filter. Every filter value is its own prerendered
 * page, so each link below is a plain navigation that works without script.
 * A link keeps the other filter only when that pair still has an essay.
 */
export function WritingIndex({ entries, filter }: { entries: readonly Entry[]; filter: Filter }) {
  const { topics, years } = buildIndex(entries);
  const topicHref = (topic?: string): string => {
    const pair = { ...(topic ? { topic } : {}), ...(filter.year ? { year: filter.year } : {}) };
    return filterPath(filterEntries(entries, pair).length > 0 ? pair : topic ? { topic } : {});
  };
  const yearHref = (year?: string): string => {
    const pair = { ...(filter.topic ? { topic: filter.topic } : {}), ...(year ? { year } : {}) };
    return filterPath(filterEntries(entries, pair).length > 0 ? pair : year ? { year } : {});
  };
  const shown = filterEntries(entries, filter);
  return (
    <section className="writing-index" aria-labelledby="writing-heading">
      <h1 id="writing-heading" className="reading-title">
        Writing
      </h1>
      <nav className="filter-bar" aria-label="Filter by topic">
        <p className="filter-label">Topic</p>
        <ul className="filter-list">
          <FilterLink href={topicHref()} current={filter.topic === undefined}>
            All
          </FilterLink>
          {topics.map((topic) => (
            <FilterLink
              key={topic.slug}
              href={topicHref(topic.slug)}
              current={filter.topic === topic.slug}
            >
              {topic.label}
            </FilterLink>
          ))}
        </ul>
      </nav>
      <nav className="filter-bar" aria-label="Filter by year">
        <p className="filter-label">Year</p>
        <ul className="filter-list">
          <FilterLink href={yearHref()} current={filter.year === undefined}>
            All
          </FilterLink>
          {years.map((year) => (
            <FilterLink key={year} href={yearHref(year)} current={filter.year === year}>
              {year}
            </FilterLink>
          ))}
        </ul>
      </nav>
      {groupByYear(shown).map((group) => (
        <section key={group.label} className="year-group" aria-labelledby={`year-${group.label}`}>
          <h2 id={`year-${group.label}`} className="year-heading">
            {group.label}
          </h2>
          <ul className="essay-list">
            {group.entries.map((entry) => (
              <li key={entry.slug} className="essay">
                <p className="essay-meta">
                  {entry.date ? (
                    <time dateTime={entry.date}>
                      {DATE_FORMAT.format(new Date(`${entry.date}T00:00:00Z`))}
                    </time>
                  ) : null}
                  {entry.tags.length > 0 ? (
                    <span className="essay-tag">{entry.tags.join(", ")}</span>
                  ) : null}
                </p>
                <h3 className="essay-title">
                  <Link className="essay-link" href={`/writing/${entry.slug}`}>
                    {entry.title}
                  </Link>
                </h3>
                <p className="essay-summary">{entry.summary}</p>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </section>
  );
}
