import { articleFilters, filterPath, parseFilter } from "@myblog/site/pages/site";
import { articles } from "@myblog/site/pages/views";
import { notFound } from "next/navigation";
import { pageMetadata, show, staticParams } from "../../../../lib/view";

export const dynamicParams = false;

type Props = { params: Promise<{ filter: string[] }> };

export const generateStaticParams = () =>
  staticParams((index) => articleFilters(index).map(({ segments }) => ({ filter: [...segments] })));

export async function generateMetadata({ params }: Props) {
  const filter = parseFilter((await params).filter);
  return filter ? pageMetadata(filterPath(filter)) : {};
}

export default async function FilteredWritingPage({ params }: Props) {
  const filter = parseFilter((await params).filter);
  if (!filter) notFound();
  return show("articles", filterPath(filter), (site) => articles(site, filter));
}
