import { fakeProvider, groundedPreview } from "@myblog/persona/preview";
import { PersonaEditor, type PreviewResult } from "@myblog/ui/PersonaEditor";
import { readNotice } from "../../../lib/notice.ts";
import { loadPersona, previewRows } from "../../../lib/persona.ts";
import { connectResolved, resolveTarget } from "../../../lib/target.ts";
import { PageFrame } from "../page-frame.tsx";

export const dynamic = "force-dynamic";

const MAX_ASK = 500;

/**
 * Shows the persona for the displayed target: voice, facts and AI switch. A question in the
 * query string is answered by the fake provider from eligible facts only; no model is called.
 */
export default async function PersonaPage({
  searchParams,
}: {
  searchParams: Promise<{
    status?: string | string[];
    detail?: string | string[];
    ask?: string | string[];
  }>;
}) {
  const params = await searchParams;
  const notice = readNotice(params);
  const question = typeof params.ask === "string" ? params.ask.slice(0, MAX_ASK) : undefined;
  let resolved: ReturnType<typeof resolveTarget>;
  try {
    resolved = resolveTarget();
  } catch {
    return <PageFrame>{null}</PageFrame>;
  }
  try {
    const connection = connectResolved(resolved);
    const now = new Date();
    const view = await loadPersona(connection, now);
    let preview: PreviewResult | undefined;
    if (question !== undefined && question.trim() !== "") {
      preview = await groundedPreview({
        question,
        voice: view.published?.voice ?? view.draft?.voice ?? "",
        facts: await previewRows(connection),
        now,
        provider: fakeProvider,
      });
    }
    return (
      <PageFrame>
        <PersonaEditor
          draft={view.draft}
          published={view.published}
          facts={view.facts}
          aiEnabled={view.aiEnabled}
          displayedTarget={resolved.target}
          saveAction="/persona/save"
          notice={notice}
          question={question}
          preview={preview}
        />
      </PageFrame>
    );
  } catch (error) {
    return (
      <PageFrame>
        <section>
          <h1>Persona</h1>
          <p role="alert">
            The database is not reachable:{" "}
            {error instanceof Error ? error.message : "unknown error"}
          </p>
        </section>
      </PageFrame>
    );
  }
}
