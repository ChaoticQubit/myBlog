import { CheckField, Field } from "./Field";
import { SHELF_KINDS, type ShelfKind } from "./lib/shelf";
import { AdminNotice, PageIntro } from "./PageIntro";
import type { AdminState } from "./TargetForm";
import { TargetForm } from "./TargetForm";

export type EditableMedia = {
  id: number;
  kind: ShelfKind;
  title: string;
  creator: string | null;
  url: string | null;
  note: string | null;
  startedOn: string | null;
  finishedOn: string | null;
  position: number;
  hidden: boolean;
  version: string;
};

type Props = {
  entries: readonly EditableMedia[];
  displayedTarget: AdminState;
  saveAction: string;
  notice?: string;
};

const KIND_LABELS: Record<ShelfKind, string> = { book: "Book", film: "Film", game: "Game" };

function Fields({ entry }: { entry?: EditableMedia }) {
  return (
    <>
      <Field label="Kind" hint="Whether this is a book, a film or a game.">
        {(control) => (
          <select {...control} name="kind" defaultValue={entry?.kind ?? "book"}>
            {SHELF_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {KIND_LABELS[kind]}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Title">
        {(control) => (
          <input
            {...control}
            type="text"
            name="title"
            defaultValue={entry?.title ?? ""}
            required
            maxLength={300}
            placeholder="The Left Hand of Darkness"
          />
        )}
      </Field>
      <Field label="Creator" hint="The author, director or studio. Optional.">
        {(control) => (
          <input
            {...control}
            type="text"
            name="creator"
            defaultValue={entry?.creator ?? ""}
            maxLength={200}
            placeholder="Ursula K. Le Guin"
          />
        )}
      </Field>
      <Field label="Link (https only)" hint="Optional page about it. Must start with https://.">
        {(control) => (
          <input
            {...control}
            type="url"
            name="url"
            defaultValue={entry?.url ?? ""}
            maxLength={2000}
            placeholder="https://example.com/the-book"
          />
        )}
      </Field>
      <Field label="Started on" hint="Optional. Pick a date, or type it as YYYY-MM-DD.">
        {(control) => (
          <input {...control} type="date" name="startedOn" defaultValue={entry?.startedOn ?? ""} />
        )}
      </Field>
      <Field
        label="Finished on"
        hint="Leave empty while you are still on it: it then shows under At the moment."
      >
        {(control) => (
          <input
            {...control}
            type="date"
            name="finishedOn"
            defaultValue={entry?.finishedOn ?? ""}
          />
        )}
      </Field>
      <Field label="Position" hint="A whole number from 0 to 9999. Lower numbers are listed first.">
        {(control) => (
          <input
            {...control}
            type="number"
            name="position"
            defaultValue={entry?.position ?? 0}
            min={0}
            max={9999}
            required
          />
        )}
      </Field>
      <Field label="Note" hint="Optional, at most 1000 characters.">
        {(control) => (
          <textarea
            {...control}
            name="note"
            defaultValue={entry?.note ?? ""}
            maxLength={1000}
            rows={2}
            placeholder="Why it is on your shelf, in a sentence or two."
          />
        )}
      </Field>
    </>
  );
}

/**
 * The shelf screen: one form to add an entry and one form per entry to edit, order or hide it.
 * Every value is rendered as text or as a control value. A new entry starts hidden; clear
 * Hidden on its own form to show it on the site. An entry with no finish date is "at the moment".
 */
export function ShelfEditor({ entries, displayedTarget, saveAction, notice }: Props) {
  return (
    <section className="shelf-editor">
      <h1>Shelf</h1>
      <PageIntro>
        The books, films and games you are reading, watching or playing. They show on the public
        Shelf page and the home page.
      </PageIntro>
      {notice ? <AdminNotice>{notice}</AdminNotice> : null}
      <h2>Add an entry</h2>
      <TargetForm action={saveAction} displayedTarget={displayedTarget} className="shelf-add">
        <input type="hidden" name="id" value="" />
        <Fields />
        <p className="field-hint">
          New entries start hidden. After adding, clear Hidden on the entry below to show it on the
          site.
        </p>
        <button type="submit">Add entry</button>
      </TargetForm>
      {entries.length === 0 ? <p>No entries yet.</p> : null}
      <ol className="shelf-entries">
        {entries.map((entry) => (
          <li key={entry.id} data-entry={entry.id}>
            <h2>{entry.title}</h2>
            <TargetForm
              action={saveAction}
              displayedTarget={displayedTarget}
              className="shelf-edit"
            >
              <input type="hidden" name="id" value={entry.id} />
              <input type="hidden" name="version" value={entry.version} />
              <Fields entry={entry} />
              <CheckField label="Hidden" hint="Tick to keep this entry off the public site.">
                {(control) => (
                  <input {...control} type="checkbox" name="hidden" defaultChecked={entry.hidden} />
                )}
              </CheckField>
              <button type="submit">Save</button>
            </TargetForm>
          </li>
        ))}
      </ol>
    </section>
  );
}
