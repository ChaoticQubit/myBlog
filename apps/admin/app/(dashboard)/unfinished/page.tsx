import { UNFINISHED_STATUSES } from "@myblog/content/unfinished";
import { Field } from "@myblog/ui/Field";
import { AdminNotice, PageIntro } from "@myblog/ui/PageIntro";
import { TargetForm } from "@myblog/ui/TargetForm";
import { readNotice } from "../../../lib/notice.ts";
import { currentTarget } from "../../../lib/target.ts";
import { contentRoot, listEntries, StoreError } from "../../../lib/unfinished-store.ts";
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

const STATUS_HINT =
  "Where the idea stands: exploring, paused, stopped, resumed or completed. Shown as a tag on the public entry.";

export default async function UnfinishedAdmin({
  searchParams,
}: {
  searchParams: Promise<{ status?: string | string[]; detail?: string | string[] }>;
}) {
  const displayed = currentTarget();
  const { list, problem } = entries();
  const notice = readNotice(await searchParams);
  return (
    <PageFrame>
      <section aria-labelledby="unfinished-admin-heading">
        <h1 id="unfinished-admin-heading">Unfinished</h1>
        <PageIntro>
          Experiments and ideas that are not done. Each one is a file in content/unfinished, and
          only published entries show on the public Unfinished page.
        </PageIntro>
        {notice ? <AdminNotice testId="notice">{notice}</AdminNotice> : null}
        <details>
          <summary>New entry</summary>
          <TargetForm action={ACTION} displayedTarget={displayed}>
            <input type="hidden" name="action" value="create" />
            <Field label="Title" hint="The name of the experiment. It also becomes the file name.">
              {(control) => (
                <input
                  {...control}
                  type="text"
                  name="title"
                  required
                  maxLength={200}
                  placeholder="Can a plain text file be a database?"
                />
              )}
            </Field>
            <Field label="Question" hint="The one question this entry is trying to answer.">
              {(control) => (
                <input
                  {...control}
                  type="text"
                  name="question"
                  required
                  maxLength={500}
                  placeholder="How far can I get with only files and grep?"
                />
              )}
            </Field>
            <Field label="Status" hint={STATUS_HINT}>
              {(control) => (
                <select {...control} name="status" defaultValue="exploring">
                  {UNFINISHED_STATUSES.map((status) => (
                    <option key={status} value={status}>
                      {status}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field
              label="Body"
              hint="What you have tried so far, written in Markdown. New entries start hidden; Publish them from the list below."
            >
              {(control) => (
                <textarea
                  {...control}
                  name="text"
                  rows={10}
                  cols={80}
                  placeholder="I started by writing notes to a folder of text files..."
                />
              )}
            </Field>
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
              <Field
                label="Entry text"
                hint="The whole file: a header between --- lines (title, question, status, dates), then the body in Markdown. Publish and Withdraw ask you to Save first if you changed it."
              >
                {(control) => (
                  <textarea
                    {...control}
                    name="text"
                    rows={16}
                    cols={80}
                    defaultValue={entry.raw}
                    placeholder="The text of the entry file"
                  />
                )}
              </Field>
              <button type="submit" name="action" value="save">
                Save
              </button>
              <button
                type="submit"
                name="action"
                value={entry.published ? "withdraw" : "publish"}
                formNoValidate
              >
                {entry.published ? "Withdraw from the site" : "Publish on the site"}
              </button>
            </TargetForm>
          </article>
        ))}
      </section>
    </PageFrame>
  );
}
