import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderEssay } from "@myblog/content/render";
import { assertNotProduction } from "../../../../fixtures/guard";

export const metadata = { title: "Privacy" };

const REPO_ROOT = join(process.cwd(), "..", "..");
const DEFAULT_TEXT =
  "A privacy statement has not been published on this site yet. Nothing here describes how information is handled until one is.";

/**
 * Reads content/privacy.md, or fixtures/privacy.md when MYBLOG_CONTENT is
 * "fixtures". Returns undefined when the file does not exist.
 */
function privacySource(env: Record<string, string | undefined>): string | undefined {
  const forced = env.MYBLOG_CONTENT === "fixtures";
  if (forced) assertNotProduction(env);
  const file = join(REPO_ROOT, forced ? "fixtures" : "content", "privacy.md");
  return existsSync(file) ? readFileSync(file, "utf8") : undefined;
}

export default async function PrivacyPage() {
  const source = privacySource(process.env);
  const { html } = source === undefined ? { html: "" } : await renderEssay(source);
  return (
    <article className="reading">
      <header className="reading-head">
        <h1 className="reading-title">Privacy</h1>
      </header>
      {source === undefined ? (
        <p>{DEFAULT_TEXT}</p>
      ) : (
        <div dangerouslySetInnerHTML={{ __html: html }} />
      )}
    </article>
  );
}
