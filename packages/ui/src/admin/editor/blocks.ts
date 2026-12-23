import { mergeAttributes, Node } from "@tiptap/core";
import { data } from "./attribute";

/** A callout box holding blocks, in one of three tones. */
export const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block*",
  defining: true,
  addAttributes: () => ({ tone: data("tone", "tone", "note", /^(note|tip|warning)$/) }),
  parseHTML: () => [{ tag: "aside[data-tone]" }],
  renderHTML: ({ HTMLAttributes }) => ["aside", mergeAttributes(HTMLAttributes), 0],
});

/** A picture named by its asset id. It never holds an address or the bytes. */
export const Picture = Node.create({
  name: "image",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes: () => ({
    assetId: { ...data("asset-id", "assetId"), default: undefined, isRequired: true },
    alt: data("alt", "alt", ""),
    caption: data("caption", "caption"),
    size: data("size", "size", "text", /^(text|wide)$/),
  }),
  parseHTML: () => [{ tag: "figure[data-asset-id]" }],
  renderHTML: ({ HTMLAttributes }) => ["figure", mergeAttributes(HTMLAttributes)],
});

/** A video named by provider and id. */
export const Embed = Node.create({
  name: "embed",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes: () => ({
    provider: data("provider", "provider", "youtube", /^(youtube|vimeo)$/),
    videoId: { ...data("video-id", "videoId"), default: undefined, isRequired: true },
    title: { ...data("title", "title"), default: undefined, isRequired: true },
  }),
  parseHTML: () => [{ tag: "div[data-video-id]" }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes)],
});
