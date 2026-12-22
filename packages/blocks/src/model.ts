import assert from "node:assert/strict";

export type Doc = { readonly version: 1; readonly blocks: readonly Block[] };
export type BlockId = string & { readonly __brand: "BlockId" };
export type HeadingLevel = 2 | 3 | 4 | 5 | 6;

export type Block = { readonly id: BlockId } & (
  | { readonly type: "heading"; readonly level: HeadingLevel; readonly content: readonly Inline[] }
  | { readonly type: "paragraph"; readonly content: readonly Inline[] }
  | {
      readonly type: "list";
      readonly style: "bullet" | "number";
      readonly items: readonly ListItem[];
    }
  | { readonly type: "tasks"; readonly items: readonly TaskItem[] }
  | { readonly type: "quote"; readonly children: readonly Block[]; readonly cite?: string }
  | {
      readonly type: "callout";
      readonly tone: "note" | "tip" | "warning";
      readonly children: readonly Block[];
    }
  | {
      readonly type: "code";
      readonly language: string | null;
      readonly code: string;
      readonly caption?: string;
    }
  | {
      readonly type: "image";
      readonly assetId: string;
      readonly alt: string;
      readonly caption?: string;
      readonly size: "text" | "wide";
    }
  | {
      readonly type: "table";
      readonly align: readonly Align[];
      readonly header: readonly (readonly Inline[])[];
      readonly rows: readonly (readonly (readonly Inline[])[])[];
    }
  | {
      readonly type: "embed";
      readonly provider: "youtube" | "vimeo";
      readonly videoId: string;
      readonly title: string;
    }
  | { readonly type: "divider" }
);

export type ListItem = { readonly content: readonly Inline[]; readonly children: readonly Block[] };
export type TaskItem = { readonly checked: boolean; readonly content: readonly Inline[] };
export type Align = "left" | "center" | "right" | null;
export type Mark = "bold" | "italic" | "strike" | "code";
export type Inline =
  | { readonly type: "text"; readonly text: string; readonly marks?: readonly Mark[] }
  | { readonly type: "link"; readonly href: string; readonly content: readonly Inline[] }
  | { readonly type: "note"; readonly noteId: string }
  | { readonly type: "break" };

export type Visit =
  | { readonly kind: "block"; readonly block: Block }
  | { readonly kind: "inline"; readonly content: readonly Inline[] }
  | { readonly kind: "string"; readonly value: string };

/** Every block, inline run and plain string of the blocks, in the order a reader meets them. */
export function* walk(blocks: readonly Block[]): Generator<Visit> {
  for (const block of blocks) {
    yield { kind: "block", block };
    switch (block.type) {
      case "heading":
      case "paragraph":
        yield { kind: "inline", content: block.content };
        break;
      case "list":
        for (const item of block.items) {
          yield { kind: "inline", content: item.content };
          yield* walk(item.children);
        }
        break;
      case "tasks":
        for (const item of block.items) yield { kind: "inline", content: item.content };
        break;
      case "quote":
        yield* walk(block.children);
        yield { kind: "string", value: block.cite ?? "" };
        break;
      case "callout":
        yield* walk(block.children);
        break;
      case "code":
        yield { kind: "string", value: block.code };
        yield { kind: "string", value: block.caption ?? "" };
        break;
      case "image":
        yield { kind: "string", value: block.alt };
        yield { kind: "string", value: block.caption ?? "" };
        break;
      case "table":
        for (const row of [block.header, ...block.rows]) {
          for (const content of row) yield { kind: "inline", content };
        }
        break;
      case "embed":
        yield { kind: "string", value: block.title };
        break;
      case "divider":
        break;
      default:
        assert.fail(`unknown block type ${(block as { type: string }).type}`);
    }
  }
}

/** The text of an inline run. `note` says what a note reference contributes. */
export function inlineText(
  content: readonly Inline[],
  note: (noteId: string) => string = () => "",
): string {
  return content
    .map((inline) => {
      switch (inline.type) {
        case "text":
          return inline.text;
        case "link":
          return inlineText(inline.content, note);
        case "note":
          return note(inline.noteId);
        case "break":
          return "\n";
        default:
          return assert.fail(`unknown inline type ${(inline as { type: string }).type}`);
      }
    })
    .join("");
}
