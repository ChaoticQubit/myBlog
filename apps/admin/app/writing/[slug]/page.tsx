import { calendarDay, parseFrontMatter } from "@myblog/content/frontmatter";
import { pinUrl } from "@myblog/content/pin";
import { renderEssay } from "@myblog/content/render";
import { type EditorValues, EssayEditor } from "@myblog/ui/EssayEditor";
import { notFound } from "next/navigation";
import {
  assembleSource,
  contentRoot,
  fieldsFromSource,
  isNewKey,
  isPlace,
  isSlug,
  NEW_KEY,
  NO_FILE,
  type Notice,
  newKey,
  type Place,
  readBuffer,
  readEssay,
} from "../../../lib/essays.ts";
import { currentTarget } from "../../../lib/target.ts";
import { PageFrame } from "../../page-frame.tsx";

type Props = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const BLANK: EditorValues = {
  title: "",
  slug: "",
  summary: "",
  tags: "",
  status: "draft",
  date: "",
  extra: "",
  body: "",
};

type Preview = { html: string; title: string; summary: string; date?: string; pins: Pin[] };
type Pin = { id: string; label: string; href: string };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "unknown error";
}

async function buildPreview(values: EditorValues): Promise<Preview | string> {
  try {
    const { front, body } = parseFrontMatter(assembleSource(values));
    const { html } = await renderEssay(body);
    return {
      html,
      title: front.title,
      summary: front.summary,
      ...(front.date === undefined ? {} : { date: calendarDay(front.date) }),
      pins: front.session.sources.map((pin) => ({
        id: pin.id,
        label: pin.label,
        href: pinUrl(pin),
      })),
    };
  } catch (error) {
    return messageOf(error);
  }
}

export default async function EditEssay({ params, searchParams }: Props) {
  const { slug: asked_slug } = await params;
  const query = await searchParams;
  if (!isSlug(asked_slug)) notFound();
  const slug = asked_slug === NEW_KEY ? newKey() : asked_slug;
  const root = contentRoot();
  const asked = query.place;
  let place: Place = isNewKey(slug) ? "drafts" : isPlace(asked) ? asked : "drafts";
  const buffer = query.preview === "1" ? readBuffer(root, place, slug) : undefined;
  let values: EditorValues = BLANK;
  let base = NO_FILE;
  let notice: Notice | undefined = buffer?.notice;
  if (buffer) {
    values = buffer.fields;
    base = buffer.base;
  } else if (!isNewKey(slug)) {
    const essay = readEssay(root, place, slug);
    if (!essay) notFound();
    base = essay.hash;
    try {
      values = fieldsFromSource(essay.source);
    } catch (error) {
      values = { ...BLANK, slug, body: essay.source };
      notice = { kind: "error", text: messageOf(error) };
    }
  } else {
    place = "drafts";
  }
  const preview = buffer ? await buildPreview(values) : undefined;
  return (
    <PageFrame>
      <section className="writing-edit">
        <h1>{isNewKey(slug) ? "New essay" : "Edit essay"}</h1>
        <p>
          <a href="/writing">All essays</a>
        </p>
        <EssayEditor
          action="/writing/edit"
          displayedTarget={currentTarget()}
          pageKey={slug}
          place={place}
          base={base}
          values={values}
          {...(notice ? { notice } : {})}
        />
        {typeof preview === "string" ? (
          <p className="editor-notice" data-kind="error" role="alert">
            Preview unavailable: {preview}
          </p>
        ) : preview ? (
          <section className="essay-preview" aria-label="Preview">
            <article className="reading">
              <header className="reading-head">
                <h2 className="reading-title">{preview.title}</h2>
                <p className="reading-summary">{preview.summary}</p>
                {preview.date ? <p className="reading-date">{preview.date}</p> : null}
              </header>
              <div className="reading-layout reading-solo">
                <div
                  className="reading-body prose"
                  dangerouslySetInnerHTML={{ __html: preview.html }}
                />
              </div>
              {preview.pins.length > 0 ? (
                <aside aria-label="Pinned sources">
                  <h3>Pinned sources</h3>
                  <ul>
                    {preview.pins.map((pin) => (
                      <li key={pin.id}>
                        <a href={pin.href}>{pin.label}</a>
                      </li>
                    ))}
                  </ul>
                </aside>
              ) : null}
            </article>
          </section>
        ) : null}
      </section>
    </PageFrame>
  );
}
