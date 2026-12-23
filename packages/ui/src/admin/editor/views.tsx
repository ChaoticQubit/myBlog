"use client";

import { type NodeViewProps, NodeViewWrapper } from "@tiptap/react";
import { createContext, useContext } from "react";
import type { LibraryPicture } from "../PictureLibrary";

export const Pictures = createContext<readonly LibraryPicture[] | null>(null);

/** A picture as it sits in the text, found in the library by its id. */
export function PictureView({ node }: NodeViewProps) {
  const pictures = useContext(Pictures);
  const { assetId, alt, caption, size } = node.attrs;
  const found = pictures?.find((each) => each.id === assetId);
  const fit =
    found?.variants.find((each) => each.width >= 1000) ??
    found?.variants[found.variants.length - 1];
  const missing = pictures ? "This picture is not in your library." : "Loading picture.";
  return (
    <NodeViewWrapper className="ed-picture" data-size={size}>
      <figure>
        {fit ? (
          <img src={fit.src} width={fit.width} height={fit.height} alt={alt} draggable={false} />
        ) : (
          <p className="ed-card">{missing}</p>
        )}
        {caption ? <figcaption>{caption}</figcaption> : null}
      </figure>
    </NodeViewWrapper>
  );
}

/** A video as a card. Nothing is fetched from the video site while writing. */
export function VideoView({ node }: NodeViewProps) {
  const { provider, title } = node.attrs;
  return (
    <NodeViewWrapper>
      <p className="ed-card">
        <strong>{provider === "vimeo" ? "Vimeo video" : "YouTube video"}</strong>
        <span>{title}</span>
      </p>
    </NodeViewWrapper>
  );
}
