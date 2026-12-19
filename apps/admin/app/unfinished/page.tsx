import { UNFINISHED_STATUSES } from "@myblog/content/unfinished";
import { TargetForm } from "@myblog/ui/TargetForm";
import { currentTarget } from "../../lib/target.ts";
import { contentRoot, listEntries, StoreError } from "../../lib/unfinished-store.ts";
import { PageFrame } from "../page-frame.tsx";

export const dynamic = "force-dynamic";

const ACTION = "/unfinished/save";

function entries() {
  try {
    return { list: listEntries(contentRoot()), problem: undefined };
  } catch (error) {
    if (error instanceof StoreError) return { list: [], problem: error.message };
    throw error;
  }
}

export default function UnfinishedAdmin() {
  const displayed = currentTarget();
  const { list, problem } = entries();
  return (
    <PageFrame>
      <section aria-labelledby="unfinished-admin-heading">
        <h1 id="unfinished-admin-heading">Unfinished</h1>
        <p>Entries in content/unfinished. Only published entries appear on the site.</p>
        <details>
          <summary>New entry</summary>
          <TargetForm action={ACTION} displayedTarget={displayed}>
            <input type="hidden" name="action" value="create" />
            <label>
              Title
              <input type="text" name="title" required maxLength={200} />
            </label>
            <label>
              Question
              <input type="text" name="question" required maxLength={500} />
            </label>
            <label>
              Status
              <select name="status" defaultValue="exploring">
                {UNFINISHED_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {status}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Body
              <textarea name="text" rows={10} cols={80} />
            </label>
            <button type="submit">Create entry</button>
          </TargetForm>
        </details>
        {problem ? <p role="alert">{problem}</p> : null}
        {list.length === 0 && !problem ? <p>No entries yet.</p> : null}
        {list.map((entry) => (
          <article key={entry.slug} aria-label={entry.slug}>
            <h2>{entry.title ?? entry.slug}</h2>
            <p>
              {entry.published ? "Published" : "Hidden"}
              {entry.status ? `, ${entry.status}` : ""}
            </p>
            {entry.error ? <p role="alert">{entry.error}</p> : null}
            <TargetForm action={ACTION} displayedTarget={displayed}>
              <input type="hidden" name="slug" value={entry.slug} />
              <input type="hidden" name="version" value={entry.version} />
              <label>
                Entry text
                <textarea name="text" rows={16} cols={80} defaultValue={entry.raw} />
              </label>
              <button type="submit" name="action" value="save">
                Save
              </button>
              <button
                type="submit"
                name="action"
                value={entry.published ? "withdraw" : "publish"}
                formNoValidate
              >
                {entry.published ? "Withdraw" : "Publish"}
              </button>
            </TargetForm>
          </article>
        ))}
      </section>
    </PageFrame>
  );
}
