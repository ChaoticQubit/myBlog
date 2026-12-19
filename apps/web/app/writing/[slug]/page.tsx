import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { commitUrl, pinUrl } from "@myblog/content/pin";
import { type ParsedEssay, parseFrontMatter, renderEssay } from "@myblog/content/render";
import { FocusToggle } from "@myblog/ui/FocusToggle";
import { SessionAside, type SessionSource } from "@myblog/ui/SessionAside";
import { notFound } from "next/navigation";
import { assertNotProduction } from "../../../../../fixtures/guard";
import { site } from "../../../../../fixtures/site";

assertNotProduction(process.env);

export const dynamicParams = false;

const ESSAYS_DIR = join(process.cwd(), "..", "..", "fixtures", "essays");
const SHORT_SHA_LENGTH = 7;

type Params = { slug: string };

function loadEssays(): ParsedEssay[] {
  return readdirSync(ESSAYS_DIR)
    .filter((name) => name.endsWith(".md"))
    .map((name) => parseFrontMatter(readFileSync(join(ESSAYS_DIR, name), "utf8")));
}

function findEssay(slug: string): ParsedEssay | undefined {
  return loadEssays().find((essay) => essay.front.slug === slug);
}

export function generateStaticParams(): Params[] {
  return loadEssays().map((essay) => ({ slug: essay.front.slug }));
}

export async function generateMetadata({ params }: { params: Promise<Params> }) {
  const essay = findEssay((await params).slug);
  if (!essay) return {};
  return { title: essay.front.title, description: essay.front.summary };
}

const DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

function formatDate(iso: string): string {
  return DATE_FORMAT.format(new Date(`${iso}T00:00:00Z`));
}

function toSources(essay: ParsedEssay): SessionSource[] {
  return essay.front.session.sources.map((pin) => ({
    label: pin.label,
    path: pin.path,
    ...(pin.lines ? { lines: pin.lines } : {}),
    shortSha: pin.commit.slice(0, SHORT_SHA_LENGTH),
    fullSha: pin.commit,
    pinHref: pinUrl(pin),
    commitHref: commitUrl(pin),
    primary: pin.primary,
  }));
}

export default async function EssayPage({ params }: { params: Promise<Params> }) {
  const essay = findEssay((await params).slug);
  if (!essay) notFound();
  const { front, body } = essay;
  const listed = site.essays.find((item) => item.slug === front.slug);
  const date = front.date ?? listed?.date;
  const projectSlug = front.projects[0];
  const project = site.projects.find((item) => item.slug === projectSlug)?.name ?? projectSlug;
  const { html } = renderEssay(body);
  return (
    <article id="essay" className="reading" data-focus="context">
      <header className="reading-head">
        <h1 className="reading-title">{front.title}</h1>
        {date ? (
          <p className="reading-date">
            <time dateTime={date}>{formatDate(date)}</time>
          </p>
        ) : null}
        <p className="reading-summary">{front.summary}</p>
        <div className="reading-tools">
          <a className="session-jump" href="#session">
            Sources and session
          </a>
          <FocusToggle targetId="essay" asideId="session" />
        </div>
      </header>
      <div className="reading-layout">
        <div className="reading-body prose" dangerouslySetInnerHTML={{ __html: html }} />
        <SessionAside
          id="session"
          {...(date ? { date } : {})}
          {...(project ? { project } : {})}
          sources={toSources(essay)}
          {...(front.session.book ? { book: front.session.book } : {})}
          {...(front.session.film ? { film: front.session.film } : {})}
        />
      </div>
    </article>
  );
}
