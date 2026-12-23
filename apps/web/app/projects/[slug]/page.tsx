import { projectSlugs } from "@myblog/site/pages/site";
import { project } from "@myblog/site/pages/views";
import { pageMetadata, show, staticParams } from "../../../lib/view";

export const dynamicParams = false;

type Props = { params: Promise<{ slug: string }> };

export const generateStaticParams = () =>
  staticParams((index) => projectSlugs(index).map((slug) => ({ slug })));

export async function generateMetadata({ params }: Props) {
  return pageMetadata(`/projects/${(await params).slug}`);
}

export default async function ProjectPage({ params }: Props) {
  const { slug } = await params;
  return show("project", `/projects/${slug}`, (site) => project(site, slug));
}
