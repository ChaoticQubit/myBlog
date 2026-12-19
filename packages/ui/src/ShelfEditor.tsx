import type { AdminState } from "./AdminFrame";
import { SHELF_KINDS, type ShelfKind } from "./lib/shelf";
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
      <label>
        Kind
        <select name="kind" defaultValue={entry?.kind ?? "book"}>
          {SHELF_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {KIND_LABELS[kind]}
            </option>
          ))}
        </select>
      </label>
      <label>
        Title
        <input
          type="text"
          name="title"
          defaultValue={entry?.title ?? ""}
          required
          maxLength={300}
        />
      </label>
      <label>
        Creator
        <input type="text" name="creator" defaultValue={entry?.creator ?? ""} maxLength={200} />
      </label>
      <label>
        Link (https only)
        <input type="url" name="url" defaultValue={entry?.url ?? ""} maxLength={2000} />
      </label>
      <label>
        Started
        <input type="date" name="startedOn" defaultValue={entry?.startedOn ?? ""} />
      </label>
      <label>
        Finished
        <input type="date" name="finishedOn" defaultValue={entry?.finishedOn ?? ""} />
      </label>
      <label>
        Position
        <input
          type="number"
          name="position"
          defaultValue={entry?.position ?? 0}
          min={0}
          max={9999}
          required
        />
      </label>
      <label>
        Note
        <textarea name="note" defaultValue={entry?.note ?? ""} maxLength={1000} rows={2} />
      </label>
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
      {notice ? <p role="status">{notice}</p> : null}
      <h2>Add an entry</h2>
      <TargetForm action={saveAction} displayedTarget={displayedTarget} className="shelf-add">
        <input type="hidden" name="id" value="" />
        <Fields />
        <p>New entries start hidden.</p>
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
              <label>
                <input type="checkbox" name="hidden" defaultChecked={entry.hidden} />
                Hidden
              </label>
              <button type="submit">Save</button>
            </TargetForm>
          </li>
        ))}
      </ol>
    </section>
  );
}
