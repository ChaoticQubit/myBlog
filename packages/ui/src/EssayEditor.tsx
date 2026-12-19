import type { AdminState } from "./AdminFrame";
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
  return (
    <fieldset className="pin-picker">
      <legend>Pin a source</legend>
      <label>
        Owner
        <input name="pin_owner" autoComplete="off" maxLength={39} />
      </label>
      <label>
        Repository
        <input name="pin_repo" autoComplete="off" maxLength={100} />
      </label>
      <label>
        Branch, tag or commit
        <input name="pin_ref" autoComplete="off" maxLength={200} />
      </label>
      <label>
        Path in the repository
        <input name="pin_path" autoComplete="off" maxLength={500} />
      </label>
      <label>
        First line
        <input name="pin_start" inputMode="numeric" pattern="[0-9]*" maxLength={7} />
      </label>
      <label>
        Last line
        <input name="pin_end" inputMode="numeric" pattern="[0-9]*" maxLength={7} />
      </label>
      <label>
        Id
        <input name="pin_id" autoComplete="off" maxLength={100} />
      </label>
      <label>
        Label
        <input name="pin_label" autoComplete="off" maxLength={200} />
      </label>
      <label className="pin-picker-check">
        <input type="checkbox" name="pin_primary" value="1" />
        Primary source
      </label>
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
        <label>
          Title
          <input name="title" defaultValue={values.title} maxLength={300} />
        </label>
        <label>
          Slug
          <input name="slug" defaultValue={values.slug} maxLength={100} />
        </label>
        <label>
          Summary
          <input name="summary" defaultValue={values.summary} maxLength={1000} />
        </label>
        <label>
          Tags, separated by commas
          <input name="tags" defaultValue={values.tags} maxLength={500} />
        </label>
        <label>
          Status
          <select name="status" defaultValue={values.status}>
            <option value="draft">draft</option>
            <option value="published">published</option>
            <option value="withdrawn">withdrawn</option>
          </select>
        </label>
        <label>
          Date
          <input name="date" defaultValue={values.date} placeholder="2026-12-18" maxLength={40} />
        </label>
        {/^new-[0-9a-f]{16}$/.test(pageKey) ? (
          <label>
            Saves into
            <select name="place" defaultValue={place}>
              <option value="drafts">drafts (never public)</option>
              <option value="content">content/writing (public)</option>
            </select>
          </label>
        ) : (
          <input type="hidden" name="place" value={place} />
        )}
      </div>
      <label className="editor-wide">
        Other front matter (YAML: projects, session, updates)
        <textarea name="extra" rows={8} defaultValue={values.extra} spellCheck={false} />
      </label>
      <label className="editor-wide">
        Body (Markdown)
        <textarea name="body" rows={24} defaultValue={values.body} />
      </label>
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
