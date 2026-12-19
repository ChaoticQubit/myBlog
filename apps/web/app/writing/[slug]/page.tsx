import { join } from "node:path";
import { type ContentSet, type Essay, loadEssays } from "@myblog/content/load";
import { renderEssay } from "@myblog/content/render";
import { notFound } from "next/navigation";
import { EssayView } from "./essay-view";

export const dynamicParams = false;

const REPO_ROOT = join(process.cwd(), "..", "..");

type Params = { slug: string };

let loaded: ContentSet | undefined;

function content(): ContentSet {
  if (process.env.NODE_ENV !== "production")
    return loadEssays({ root: REPO_ROOT, env: process.env });
  loaded ??= loadEssays({ root: REPO_ROOT, env: process.env });
  return loaded;
}

function findEssay(slug: string): Essay | undefined {
  return content().published.find((essay) => essay.front.slug === slug);
}

export function generateStaticParams(): Params[] {
  return content().published.map((essay) => ({ slug: essay.front.slug }));
}

export async function generateMetadata({ params }: { params: Promise<Params> }) {
  const essay = findEssay((await params).slug);
  if (!essay) return {};
  return { title: essay.front.title, description: essay.front.summary };
}

export default async function EssayPage({ params }: { params: Promise<Params> }) {
  const essay = findEssay((await params).slug);
  if (!essay) notFound();
  const { html, headings } = await renderEssay(essay.body);
  return <EssayView front={essay.front} html={html} headings={headings} />;
}
