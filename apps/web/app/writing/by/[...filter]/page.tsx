import { notFound } from "next/navigation";
import {
  allFilters,
  type Filter,
  filterEntries,
  filterSegments,
  parseFilter,
  publishedEntries,
  topicSlug,
  WritingIndex,
} from "../../writing-index";

export const dynamicParams = false;

type Params = { filter: string[] };

export function generateStaticParams(): Params[] {
  return allFilters(publishedEntries()).map((filter) => ({ filter: filterSegments(filter) }));
}

function title(filter: Filter, labels: ReadonlyMap<string, string>): string {
  const parts = [
    ...(filter.topic ? [labels.get(filter.topic) ?? filter.topic] : []),
    ...(filter.year ? [filter.year] : []),
  ];
  return `Writing: ${parts.join(", ")}`;
}

function labelsOf(entries: ReturnType<typeof publishedEntries>): Map<string, string> {
  return new Map(
    entries.flatMap((entry) => entry.tags.map((tag): [string, string] => [topicSlug(tag), tag])),
  );
}

export async function generateMetadata({ params }: { params: Promise<Params> }) {
  const filter = parseFilter((await params).filter);
  return filter ? { title: title(filter, labelsOf(publishedEntries())) } : {};
}

export default async function FilteredWritingPage({ params }: { params: Promise<Params> }) {
  const filter = parseFilter((await params).filter);
  const entries = publishedEntries();
  if (!filter || filterEntries(entries, filter).length === 0) notFound();
  return <WritingIndex entries={entries} filter={filter} />;
}
