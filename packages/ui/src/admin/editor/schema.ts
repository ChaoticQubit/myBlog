import { type AnyExtension, Extension } from "@tiptap/core";
import Blockquote from "@tiptap/extension-blockquote";
import Bold from "@tiptap/extension-bold";
import Code from "@tiptap/extension-code";
import CodeBlock from "@tiptap/extension-code-block";
import Document from "@tiptap/extension-document";
import HardBreak from "@tiptap/extension-hard-break";
import Heading from "@tiptap/extension-heading";
import HorizontalRule from "@tiptap/extension-horizontal-rule";
import Italic from "@tiptap/extension-italic";
import Link from "@tiptap/extension-link";
import { BulletList, ListItem, OrderedList, TaskItem, TaskList } from "@tiptap/extension-list";
import Paragraph from "@tiptap/extension-paragraph";
import Strike from "@tiptap/extension-strike";
import Text from "@tiptap/extension-text";
import { data } from "./attribute";
import { Callout, Embed, Picture } from "./blocks";
import { linkable, onlyLinkable } from "./href";
import { Note } from "./note";
import { tableExtensions } from "./table";

const BLOCKS = [
  "paragraph",
  "heading",
  "bulletList",
  "orderedList",
  "taskList",
  "blockquote",
  "callout",
  "codeBlock",
  "image",
  "table",
  "embed",
  "horizontalRule",
];

const ID = /^[A-Za-z0-9_-]{1,100}$/;
const LANGUAGE = /^[A-Za-z0-9_+-]+$/;

const BlockIds = Extension.create({
  name: "blockIds",
  addGlobalAttributes: () => [
    { types: BLOCKS, attributes: { id: { ...data("id", "id", null, ID), keepOnSplit: false } } },
  ],
});

/**
 * The essay editor's schema: every block and inline a document can hold, and
 * nothing else it can be given. The node names are what the server converts.
 */
export const editorExtensions: AnyExtension[] = [
  Document.extend({ content: "block*" }),
  Text,
  Paragraph,
  Heading.extend({
    addAttributes: () => ({ level: { default: 2, rendered: false } }),
  }).configure({ levels: [2, 3, 4, 5, 6] }),
  BulletList.extend({ content: "listItem*" }),
  OrderedList.extend({ content: "listItem*", addAttributes: () => ({}) }),
  ListItem,
  TaskList.extend({ content: "taskItem*" }),
  TaskItem.extend({ content: "paragraph" }),
  Blockquote.extend({
    content: "block*",
    addAttributes: () => ({ cite: data("cite", "cite") }),
  }),
  Callout,
  CodeBlock.extend({
    addAttributes() {
      const attributes = this.parent?.() ?? {};
      const stock = attributes.language?.parseHTML;
      const language = (element: HTMLElement) => {
        const name = stock?.(element);
        return typeof name === "string" && LANGUAGE.test(name) ? name : null;
      };
      return {
        ...attributes,
        language: { ...attributes.language, parseHTML: language },
        caption: data("caption", "caption"),
      };
    },
  }),
  Picture,
  ...tableExtensions,
  Embed,
  HorizontalRule,
  HardBreak,
  Note,
  Link.extend({
    inclusive: false,
    addProseMirrorPlugins() {
      return [...(this.parent?.() ?? []), onlyLinkable];
    },
    addAttributes: () => ({
      href: { default: null, parseHTML: (element) => element.getAttribute("href") },
    }),
  }).configure({
    openOnClick: false,
    autolink: false,
    isAllowedUri: linkable,
  }),
  Bold,
  Italic,
  Strike,
  Code.extend({ excludes: "" }),
  BlockIds,
];
