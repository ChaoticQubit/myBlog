import { articleSlugs } from "@myblog/site/pages/site";
import { article } from "@myblog/site/pages/views";
import { pageMetadata, show, staticParams } from "../../../lib/view";

export const dynamicParams = false;

type Props = { params: Promise<{ slug: string }> };

export const generateStaticParams = () =>
  staticParams((index) => articleSlugs(index).map((slug) => ({ slug })));

export async function generateMetadata({ params }: Props) {
  return pageMetadata(`/writing/${(await params).slug}`);
}

export default async function ArticlePage({ params }: Props) {
  const { slug } = await params;
  return show("article", `/writing/${slug}`, (site) => article(site, slug));
}
