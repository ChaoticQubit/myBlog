import type { AdminState } from "./AdminFrame";
import { TargetForm } from "./TargetForm";

export type EditableVersion = {
  id: number;
  voice: string;
  styleExamples: readonly string[];
  boundaries: string;
  version: string;
};

export type EditableFact = {
  id: number;
  label: string;
  body: string;
  source: string | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  expiresOn: string | null;
  status: "private" | "approved" | "expired" | "revoked";
  generation: number;
  version: string;
};

export type PreviewResult =
  { kind: "answer"; text: string; labels: readonly string[] } | { kind: "abstain"; text: string };

type Props = {
  draft: EditableVersion | null;
  published: {
    publishedAt: string;
    voice: string;
    styleExamples: readonly string[];
    boundaries: string;
  } | null;
  facts: readonly EditableFact[];
  aiEnabled: boolean;
  displayedTarget: AdminState;
  saveAction: string;
  notice?: string;
  question?: string;
  preview?: PreviewResult;
};

const STATUS_LABELS: Record<EditableFact["status"], string> = {
  private: "Private, not approved",
  approved: "Approved for public AI answers",
  expired: "Expired",
  revoked: "Revoked",
};

function FactFields({ fact }: { fact?: EditableFact }) {
  return (
    <>
      <label>
        Public-safe label
        <input type="text" name="label" defaultValue={fact?.label ?? ""} required maxLength={200} />
      </label>
      <label>
        Fact
        <textarea name="body" defaultValue={fact?.body ?? ""} required maxLength={2000} rows={3} />
      </label>
      <label>
        Source
        <input type="text" name="source" defaultValue={fact?.source ?? ""} maxLength={300} />
      </label>
      <label>
        Effective from
        <input type="date" name="effectiveFrom" defaultValue={fact?.effectiveFrom ?? ""} />
      </label>
      <label>
        Effective until
        <input type="date" name="effectiveTo" defaultValue={fact?.effectiveTo ?? ""} />
      </label>
      <label>
        Expires on
        <input type="date" name="expiresOn" defaultValue={fact?.expiresOn ?? ""} />
      </label>
    </>
  );
}

/**
 * The persona screen: AI on or off, the voice draft and its publish action, the facts with the
 * explicit Allow in public AI answers approval and a revoke, and a preview that uses only the
 * fake provider. Every value is rendered as text or as a control value.
 */
export function PersonaEditor(props: Props) {
  const { draft, published, facts, aiEnabled, displayedTarget, saveAction, notice } = props;
  return (
    <section className="shelf-editor persona-editor">
      <h1>Persona</h1>
      {notice ? <p role="status">{notice}</p> : null}

      <h2>Public AI answers</h2>
      <TargetForm action={saveAction} displayedTarget={displayedTarget} className="persona-ai">
        <input type="hidden" name="intent" value="ai" />
        <label>
          <input type="checkbox" name="enabled" defaultChecked={aiEnabled} />
          AI answers on
        </label>
        <button type="submit">Save AI setting</button>
      </TargetForm>

      <h2>Voice</h2>
      <p>
        {published
          ? `Published ${published.publishedAt.slice(0, 10)}.`
          : "No voice is published yet."}{" "}
        Voice examples shape style only and grant no factual authority.
      </p>
      <TargetForm action={saveAction} displayedTarget={displayedTarget} className="persona-voice">
        <input type="hidden" name="intent" value="voice" />
        <input type="hidden" name="id" value={draft?.id ?? ""} />
        <input type="hidden" name="version" value={draft?.version ?? ""} />
        <label>
          Voice
          <textarea
            name="voice"
            defaultValue={draft?.voice ?? published?.voice ?? ""}
            required
            maxLength={2000}
            rows={3}
          />
        </label>
        <label>
          Voice examples, one per line
          <textarea
            name="styleExamples"
            defaultValue={(draft?.styleExamples ?? published?.styleExamples ?? []).join("\n")}
            rows={4}
          />
        </label>
        <label>
          Boundaries
          <textarea
            name="boundaries"
            defaultValue={draft?.boundaries ?? published?.boundaries ?? ""}
            maxLength={1000}
            rows={2}
          />
        </label>
        <button type="submit">Save draft</button>
      </TargetForm>
      {draft ? (
        <TargetForm
          action={saveAction}
          displayedTarget={displayedTarget}
          className="persona-publish"
        >
          <input type="hidden" name="intent" value="publish" />
          <input type="hidden" name="id" value={draft.id} />
          <button type="submit">Publish draft</button>
        </TargetForm>
      ) : null}

      <h2>Preview</h2>
      <form method="get" action="/persona" className="persona-preview">
        <label>
          Ask the fake provider
          <input type="text" name="ask" defaultValue={props.question ?? ""} maxLength={500} />
        </label>
        <button type="submit">Preview</button>
      </form>
      {props.preview ? (
        <div className="persona-answer" data-kind={props.preview.kind}>
          <p>{props.preview.text}</p>
          {props.preview.kind === "answer" ? <p>Cited: {props.preview.labels.join(", ")}</p> : null}
        </div>
      ) : null}

      <h2>Add a fact</h2>
      <TargetForm action={saveAction} displayedTarget={displayedTarget} className="persona-add">
        <input type="hidden" name="intent" value="fact" />
        <input type="hidden" name="id" value="" />
        <FactFields />
        <p>New facts start private and are never used until you approve them.</p>
        <button type="submit">Add fact</button>
      </TargetForm>

      {facts.length === 0 ? <p>No facts yet.</p> : null}
      <ol className="shelf-entries">
        {facts.map((fact) => (
          <li key={fact.id} data-fact={fact.id}>
            <h2>{fact.label}</h2>
            <p data-status={fact.status}>{STATUS_LABELS[fact.status]}</p>
            {fact.status === "revoked" ? (
              <p>{fact.body}</p>
            ) : (
              <>
                <TargetForm
                  action={saveAction}
                  displayedTarget={displayedTarget}
                  className="persona-edit"
                >
                  <input type="hidden" name="intent" value="fact" />
                  <input type="hidden" name="id" value={fact.id} />
                  <input type="hidden" name="version" value={fact.version} />
                  <FactFields fact={fact} />
                  <p>Saving an edit withdraws an earlier approval.</p>
                  <button type="submit">Save fact</button>
                </TargetForm>
                {fact.status === "private" ? (
                  <TargetForm
                    action={saveAction}
                    displayedTarget={displayedTarget}
                    className="persona-approve"
                  >
                    <input type="hidden" name="intent" value="approve" />
                    <input type="hidden" name="id" value={fact.id} />
                    <input type="hidden" name="version" value={fact.version} />
                    <label>
                      <input type="checkbox" name="allow" />
                      Allow in public AI answers
                    </label>
                    <button type="submit">Approve</button>
                  </TargetForm>
                ) : null}
                <TargetForm
                  action={saveAction}
                  displayedTarget={displayedTarget}
                  className="persona-revoke"
                >
                  <input type="hidden" name="intent" value="revoke" />
                  <input type="hidden" name="id" value={fact.id} />
                  <button type="submit">Revoke</button>
                </TargetForm>
              </>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
