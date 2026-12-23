export type BlockKind =
  | "heading2"
  | "heading3"
  | "heading4"
  | "bulletList"
  | "orderedList"
  | "taskList"
  | "blockquote"
  | "note"
  | "tip"
  | "warning"
  | "codeBlock"
  | "picture"
  | "table"
  | "video"
  | "divider"
  | "link"
  | "sideNote";

export type Item = { readonly kind: BlockKind; readonly label: string; readonly also: string };

export const BLOCK_ITEMS: readonly Item[] = [
  { kind: "heading2", label: "Heading", also: "h2 title section" },
  { kind: "heading3", label: "Smaller heading", also: "h3 subheading" },
  { kind: "heading4", label: "Smallest heading", also: "h4 subheading" },
  { kind: "bulletList", label: "Bulleted list", also: "points dots" },
  { kind: "orderedList", label: "Numbered list", also: "steps ordered" },
  { kind: "taskList", label: "Task list", also: "checklist todo ticks" },
  { kind: "blockquote", label: "Quote", also: "citation" },
  { kind: "note", label: "Note box", also: "callout" },
  { kind: "tip", label: "Tip box", also: "callout hint" },
  { kind: "warning", label: "Warning box", also: "callout caution" },
  { kind: "codeBlock", label: "Code block", also: "program snippet" },
  { kind: "picture", label: "Picture", also: "image photo" },
  { kind: "table", label: "Table", also: "grid rows columns" },
  { kind: "video", label: "Video", also: "youtube vimeo film" },
  { kind: "divider", label: "Divider", also: "line rule separator" },
  { kind: "link", label: "Link", also: "address url web" },
  { kind: "sideNote", label: "Side note", also: "footnote margin" },
];

/** The entries whose name, or another name for them, has a word starting with what was typed. */
export function matching(query: string): readonly Item[] {
  const typed = query.trim().toLowerCase();
  return BLOCK_ITEMS.filter(({ label, also }) =>
    ` ${label} ${also}`.toLowerCase().includes(` ${typed}`),
  );
}
