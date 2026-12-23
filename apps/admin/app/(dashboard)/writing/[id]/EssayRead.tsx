import { outline } from "@myblog/blocks/outline";
import { type BlockProps, type DocImages, DocView } from "@myblog/blocks/render";
import type { Essay } from "../../../../lib/articles.ts";
import { listPictures } from "../../../../lib/pictures.ts";

/** The dashboard lets no other site into a frame, so a video is named rather than played. */
function Video({ block }: BlockProps<"embed">) {
  return <p className="es-video">{`Video: ${block.title}. It plays on your site.`}</p>;
}

/** The saved essay as its readers will see it, drawn by the site's own renderer. */
export async function EssayRead({ essay }: { essay: Essay }) {
  const images: DocImages = Object.fromEntries(
    (await listPictures()).map((picture) => [
      picture.id,
      {
        alt: picture.alt,
        caption: picture.caption ?? undefined,
        variants: picture.variants,
      },
    ]),
  );
  const notes = [
    ...[...essay.notes].map(([id, content]) => ({ id, content })),
    ...essay.richNotes.map((note) => ({
      id: note.key,
      label: note.sourceKey ?? "A comparison, shown on your site",
    })),
  ];
  return (
    <article>
      <h1>{essay.fields.title || "Untitled"}</h1>
      <div className="es-text">
        {essay.doc.blocks.length === 0 ? (
          <p className="adm-mut">Nothing written yet.</p>
        ) : (
          <DocView
            doc={essay.doc}
            outline={outline(essay.doc)}
            images={images}
            notes={notes}
            components={{ embed: Video }}
          />
        )}
      </div>
    </article>
  );
}
