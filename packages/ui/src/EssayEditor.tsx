import { CheckField, Field } from "./Field";
import type { AdminState } from "./TargetForm";
import { TargetForm } from "./TargetForm";

export type EditorValues = {
  title: string;
  slug: string;
  summary: string;
  tags: string;
  status: string;
  date: string;
  extra: string;
  body: string;
};

type Notice = { kind: "ok" | "error"; text: string };

type Props = {
  action: string;
  displayedTarget: AdminState;
  pageKey: string;
  place: "drafts" | "content";
  base: string;
  values: EditorValues;
  notice?: Notice;
};

/**
 * A fieldset that checks a source pin before it joins the essay.
 * The check runs on the server through the pin resolver; this form only collects the input.
 */
export function PinPicker() {
  const pins: { label: string; name: string; hint: string; placeholder: string; extra?: object }[] =
    [
      {
        label: "Owner",
        name: "pin_owner",
        hint: "The GitHub user or organisation that owns the repository.",
        placeholder: "rust-lang",
        extra: { maxLength: 39 },
      },
      {
        label: "Repository",
        name: "pin_repo",
        hint: "The repository name, without the owner.",
        placeholder: "rust",
        extra: { maxLength: 100 },
      },
      {
        label: "Branch, tag or commit",
        name: "pin_ref",
        hint: "Where in its history to read the file from. A commit hash is the safest.",
        placeholder: "main",
        extra: { maxLength: 200 },
      },
      {
        label: "Path in the repository",
        name: "pin_path",
        hint: "The file to quote, from the repository root.",
        placeholder: "src/main.rs",
        extra: { maxLength: 500 },
      },
      {
        label: "First line",
        name: "pin_start",
        hint: "The first line of the quote, as a number.",
        placeholder: "1",
        extra: { inputMode: "numeric", pattern: "[0-9]*", maxLength: 7 },
      },
      {
        label: "Last line",
        name: "pin_end",
        hint: "The last line of the quote, as a number.",
        placeholder: "20",
        extra: { inputMode: "numeric", pattern: "[0-9]*", maxLength: 7 },
      },
      {
        label: "Id",
        name: "pin_id",
        hint: "A short name you use to refer to this source in the essay.",
        placeholder: "entry-point",
        extra: { maxLength: 100 },
      },
      {
        label: "Label",
        name: "pin_label",
        hint: "The words readers see for this source.",
        placeholder: "The entry point",
        extra: { maxLength: 200 },
      },
    ];
  return (
    <fieldset className="pin-picker">
      <legend>Pin a source</legend>
      <p className="field-hint">
        A pin quotes lines from a file on GitHub and records the exact version, so the quote never
        drifts. It is checked against GitHub before it is added to the front matter.
      </p>
      {pins.map((pin) => (
        <Field key={pin.name} label={pin.label} hint={pin.hint}>
          {(control) => (
            <input
              {...control}
              name={pin.name}
              autoComplete="off"
              placeholder={pin.placeholder}
              {...pin.extra}
            />
          )}
        </Field>
      ))}
      <CheckField
        label="Primary source"
        hint="Tick if the essay is mainly about this source."
        className="pin-picker-check"
      >
        {(control) => <input {...control} type="checkbox" name="pin_primary" value="1" />}
      </CheckField>
      <button type="submit" name="intent" value="pin" formNoValidate>
        Verify and insert pin
      </button>
    </fieldset>
  );
}

/**
 * The essay editor: front matter fields, the Markdown body and the pin picker in one form.
 * Every button posts to one route handler, which decides by the intent field.
 * Nothing here needs a script, and the preview is rendered by the server.
 */
export function EssayEditor({
  action,
  displayedTarget,
  pageKey,
  place,
  base,
  values,
  notice,
}: Props) {
  return (
    <TargetForm action={action} displayedTarget={displayedTarget} className="essay-editor">
      <input type="hidden" name="key" value={pageKey} />
      <input type="hidden" name="base" value={base} />
      {notice ? (
        <p
          className="editor-notice"
          data-kind={notice.kind}
          role={notice.kind === "error" ? "alert" : "status"}
        >
          {notice.text}
        </p>
      ) : null}
      <div className="editor-fields">
        <Field label="Title" hint="The essay's headline.">
          {(control) => (
            <input
              {...control}
              name="title"
              defaultValue={values.title}
              maxLength={300}
              placeholder="Where does an agent wake up?"
            />
          )}
        </Field>
        <Field
          label="Slug"
          hint="The web address: /writing/ followed by this. Lowercase letters, numbers and dashes."
        >
          {(control) => (
            <input
              {...control}
              name="slug"
              defaultValue={values.slug}
              maxLength={100}
              placeholder="where-does-an-agent-wake-up"
            />
          )}
        </Field>
        <Field label="Summary" hint="One or two sentences that describe the essay.">
          {(control) => (
            <input
              {...control}
              name="summary"
              defaultValue={values.summary}
              maxLength={1000}
              placeholder="What the essay asks and what it finds."
            />
          )}
        </Field>
        <Field label="Tags, separated by commas" hint="For example: agents, memory.">
          {(control) => (
            <input
              {...control}
              name="tags"
              defaultValue={values.tags}
              maxLength={500}
              placeholder="agents, memory"
            />
          )}
        </Field>
        <Field
          label="Status"
          hint="Draft is private. Published shows on the site after the next publish. Withdrawn takes it down."
        >
          {(control) => (
            <select {...control} name="status" defaultValue={values.status}>
              <option value="draft">draft</option>
              <option value="published">published</option>
              <option value="withdrawn">withdrawn</option>
            </select>
          )}
        </Field>
        <Field label="Date" hint="The publication date, written YYYY-MM-DD.">
          {(control) => (
            <input
              {...control}
              name="date"
              defaultValue={values.date}
              placeholder="2026-12-18"
              maxLength={40}
            />
          )}
        </Field>
        {/^new-[0-9a-f]{16}$/.test(pageKey) ? (
          <Field
            label="Saves into"
            hint="Drafts stay on your computer; content/writing is what gets published."
          >
            {(control) => (
              <select {...control} name="place" defaultValue={place}>
                <option value="drafts">drafts (never public)</option>
                <option value="content">content/writing (public)</option>
              </select>
            )}
          </Field>
        ) : (
          <input type="hidden" name="place" value={place} />
        )}
      </div>
      <Field
        label="Other front matter (YAML: projects, session, updates)"
        hint="Advanced. Extra header fields written as YAML; pins you insert appear here."
        className="editor-wide"
      >
        {(control) => (
          <textarea
            {...control}
            name="extra"
            rows={8}
            defaultValue={values.extra}
            spellCheck={false}
            placeholder={"projects:\n  - my-project"}
          />
        )}
      </Field>
      <Field
        label="Body (Markdown)"
        hint="The essay itself. Use ## for headings, blank lines between paragraphs, and - for lists."
        className="editor-wide"
      >
        {(control) => (
          <textarea
            {...control}
            name="body"
            rows={24}
            defaultValue={values.body}
            placeholder="Start writing here."
          />
        )}
      </Field>
      <PinPicker />
      <div className="editor-actions">
        <button type="submit" name="intent" value="preview" formNoValidate>
          Preview
        </button>
        <button type="submit" name="intent" value="shelf" formNoValidate>
          Snapshot shelf
        </button>
        <button type="submit" name="intent" value="save">
          Save
        </button>
      </div>
    </TargetForm>
  );
}
