import { PageIntro } from "@myblog/ui/PageIntro";
import Link from "next/link";
import { contentRoot, listEssays } from "../../lib/essays.ts";
import { PageFrame } from "../page-frame.tsx";

export const dynamic = "force-dynamic";

const PLACE_LABEL = { drafts: "draft file", content: "content/writing" } as const;

export default function WritingList() {
  const rows = listEssays(contentRoot());
  return (
    <PageFrame>
      <section className="writing-list">
        <h1>Writing</h1>
        <PageIntro>
          Your essays. Drafts are private files; essays in content/writing and marked published show
          on the public Writing page and the home page after the next publish.
        </PageIntro>
        <p>
          <Link href="/writing/new">New essay</Link>
        </p>
        {rows.length === 0 ? (
          <p>No essays yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th scope="col">Title</th>
                <th scope="col">Status</th>
                <th scope="col">Date</th>
                <th scope="col">Stored in</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={`${row.place}:${row.slug}`}>
                  <th scope="row">
                    <Link href={`/writing/${row.slug}?place=${row.place}`}>{row.title}</Link>
                    {row.error ? <p role="alert">{row.error}</p> : null}
                  </th>
                  <td>{row.status}</td>
                  <td>{row.date ?? ""}</td>
                  <td>{PLACE_LABEL[row.place]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </PageFrame>
  );
}
