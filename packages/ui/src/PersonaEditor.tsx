import type { AdminState } from "./AdminFrame";
import { CheckField, Field } from "./Field";
import { AdminNotice, PageIntro } from "./PageIntro";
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
      <Field
        label="Public-safe label"
        hint="A short title for the fact. The chat may show it to visitors as a citation, so keep it safe to publish."
      >
        {(control) => (
          <input
            {...control}
            type="text"
            name="label"
            defaultValue={fact?.label ?? ""}
            required
            maxLength={200}
            placeholder="Where I live"
          />
        )}
      </Field>
      <Field
        label="Fact"
        hint="One plain statement the chat may repeat as true, at most 2000 characters."
      >
        {(control) => (
          <textarea
            {...control}
            name="body"
            defaultValue={fact?.body ?? ""}
            required
            maxLength={2000}
            rows={3}
            placeholder="I live in a small town and work from home."
          />
        )}
      </Field>
      <Field
        label="Source"
        hint="Optional. Where this comes from, such as a link or a document name."
      >
        {(control) => (
          <input
            {...control}
            type="text"
            name="source"
            defaultValue={fact?.source ?? ""}
            maxLength={300}
            placeholder="https://example.com/where-this-is-written"
          />
        )}
      </Field>
      <Field label="Effective from" hint="Optional. The chat uses the fact only from this date.">
        {(control) => (
          <input
            {...control}
            type="date"
            name="effectiveFrom"
            defaultValue={fact?.effectiveFrom ?? ""}
          />
        )}
      </Field>
      <Field
        label="Effective until"
        hint="Optional. The chat stops using the fact after this date."
      >
        {(control) => (
          <input
            {...control}
            type="date"
            name="effectiveTo"
            defaultValue={fact?.effectiveTo ?? ""}
          />
        )}
      </Field>
      <Field label="Expires on" hint="Optional. After this date the chat no longer uses the fact.">
        {(control) => (
          <input {...control} type="date" name="expiresOn" defaultValue={fact?.expiresOn ?? ""} />
        )}
      </Field>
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
      <PageIntro>
        How the chat on the public site answers visitors: its voice, the facts it may use and an on
        or off switch. Changes reach the chat without a new build.
      </PageIntro>
      {notice ? <AdminNotice>{notice}</AdminNotice> : null}

      <h2>Public AI answers</h2>
      <TargetForm action={saveAction} displayedTarget={displayedTarget} className="persona-ai">
        <input type="hidden" name="intent" value="ai" />
        <CheckField
          label="AI answers on"
          hint="When this is off, the public chat does not answer visitors' questions."
        >
          {(control) => (
            <input {...control} type="checkbox" name="enabled" defaultChecked={aiEnabled} />
          )}
        </CheckField>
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
        <Field
          label="Voice"
          hint="How the chat should sound, in a sentence or two. It sets style only and adds no facts."
        >
          {(control) => (
            <textarea
              {...control}
              name="voice"
              defaultValue={draft?.voice ?? published?.voice ?? ""}
              required
              maxLength={2000}
              rows={3}
              placeholder="Warm, plain and a little dry. Short sentences."
            />
          )}
        </Field>
        <Field
          label="Voice examples, one per line"
          hint="A few sentences in your own voice, one per line. They shape tone only."
        >
          {(control) => (
            <textarea
              {...control}
              name="styleExamples"
              defaultValue={(draft?.styleExamples ?? published?.styleExamples ?? []).join("\n")}
              rows={4}
              placeholder="Happy to help. Here is what I know."
            />
          )}
        </Field>
        <Field
          label="Boundaries"
          hint="Topics the chat must decline, for example private life. Optional."
        >
          {(control) => (
            <textarea
              {...control}
              name="boundaries"
              defaultValue={draft?.boundaries ?? published?.boundaries ?? ""}
              maxLength={1000}
              rows={2}
              placeholder="Do not discuss my family or my address."
            />
          )}
        </Field>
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
        <Field
          label="Ask the fake provider"
          hint="Type a visitor's question to see how the chat would answer from your approved facts. No AI model is called here."
        >
          {(control) => (
            <input
              {...control}
              type="text"
              name="ask"
              defaultValue={props.question ?? ""}
              maxLength={500}
              placeholder="Where does Sample Person live?"
            />
          )}
        </Field>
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
        <p className="field-hint">
          New facts start private and are never used until you approve them.
        </p>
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
                  <p className="field-hint">Saving an edit withdraws an earlier approval.</p>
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
                    <CheckField
                      label="Allow in public AI answers"
                      hint="Tick to let the chat use this fact. Without it the fact stays private."
                    >
                      {(control) => <input {...control} type="checkbox" name="allow" />}
                    </CheckField>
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
