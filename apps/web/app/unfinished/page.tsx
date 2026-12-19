import { join } from "node:path";
import { loadUnfinished, type UnfinishedSet } from "@myblog/content/unfinished";
import { UnfinishedEntry } from "@myblog/ui/UnfinishedEntry";

export const metadata = {
  title: "Unfinished",
  description: "Experiments and paused work, with the question each one asked.",
};

const REPO_ROOT = join(process.cwd(), "..", "..");

let loaded: UnfinishedSet | undefined;

function shelf(): UnfinishedSet {
  if (process.env.NODE_ENV !== "production") {
    return loadUnfinished({ root: REPO_ROOT, env: process.env });
  }
  loaded ??= loadUnfinished({ root: REPO_ROOT, env: process.env });
  return loaded;
}

function paragraphsOf(body: string): string[] {
  return body
    .split(/\r?\n\s*\r?\n/)
    .map((block) => block.replace(/\s+/g, " ").trim())
    .filter((block) => block !== "");
}

export default function UnfinishedPage() {
  const { published } = shelf();
  return (
    <section aria-labelledby="unfinished-heading">
      <h1 id="unfinished-heading" className="reading-title">
        Unfinished
      </h1>
      <p className="unfinished-intro">
        Work I chose to share before it was done. Dates here are written by me, not read from
        GitHub.
      </p>
      {published.length === 0 ? <p>Nothing is shared here yet.</p> : null}
      {published.map(({ front, body }) => (
        <UnfinishedEntry
          key={front.slug}
          slug={front.slug}
          title={front.title}
          question={front.question}
          status={front.status}
          lastTouched={front.lastTouched}
          paragraphs={paragraphsOf(body)}
          evidence={front.evidence}
          {...(front.nextExperiment ? { nextExperiment: front.nextExperiment } : {})}
          {...(front.project ? { projectSlug: front.project } : {})}
        />
      ))}
    </section>
  );
}
