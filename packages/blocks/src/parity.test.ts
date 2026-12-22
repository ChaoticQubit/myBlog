import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFrontMatter } from "@myblog/content/frontmatter";
import { renderEssay } from "@myblog/content/render";
import { markPassages, resolveUpdates, UPDATE_LABELS, updateAnchor } from "@myblog/content/updates";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { fromMarkdown } from "./from-markdown";
import { highlightDoc } from "./highlight";
import { type HtmlToken, isVoid, tokens } from "./html.testing";
import { walk } from "./model";
import { outline } from "./outline";
import { type DocUpdate, DocView } from "./render";

const fixtures = join(import.meta.dir, "../../../fixtures");
const files = [
  ...["essays", "unfinished"].flatMap((folder) =>
    readdirSync(join(fixtures, folder))
      .filter((name) => name.endsWith(".md"))
      .map((name) => join(folder, name)),
  ),
  "about.md",
  "privacy.md",
];
const read = (file: string) => readFileSync(join(fixtures, file), "utf8");
const body = (file: string) => read(file).replace(/^---\n[\s\S]*?\n---\n/, "");

const MARK_TAGS = new Set(["strong", "em", "del", "code"]);
const BLOCK_TAGS = new Set(
  "p ul ol li blockquote h2 h3 h4 h5 h6 table thead tbody tr th td pre section hr br".split(" "),
);

type Open = { readonly tag: string; readonly dropped: boolean; filled: boolean };

/**
 * Turns markup into comparable lines. The whole list of allowances:
 * attribute order and case are ignored; a `<p>` that opens an `<li>` is
 * unwrapped (the document does not keep loose lists); the new table wrapper, `th` scope
 * and task item label are unwrapped; mark elements become a set on each text
 * run; outside `pre`, white space runs collapse and are trimmed beside block
 * elements; a plain code block loses the old renderer's final newline.
 */
function normalised(html: string): string[] {
  const open: Open[] = [];
  const flat: (HtmlToken | { kind: "run"; text: string; marks: string })[] = [];
  const inside = (tag: string) => open.some((entry) => entry.tag === tag);
  for (const token of tokens(html)) {
    if (token.kind === "text") {
      const holder = open.at(-1);
      if (holder && token.text.trim() !== "") holder.filled = true;
      const marks = open
        .map((entry) => entry.tag)
        .filter((tag) => MARK_TAGS.has(tag) && !(tag === "code" && inside("pre")));
      const set = [...new Set(marks)].sort().join("+");
      const last = flat.at(-1);
      if (last?.kind === "run" && last.marks === set) last.text += token.text;
      else flat.push({ kind: "run", text: token.text, marks: set });
      continue;
    }
    if (token.kind === "close") {
      const entry = open.pop();
      expect(entry?.tag).toBe(token.tag);
      if (!entry?.dropped) flat.push(token);
      continue;
    }
    const parent = open.at(-1);
    const opensItem = token.tag === "p" && parent?.tag === "li" && !parent.filled;
    if (parent) parent.filled = true;
    const mark = MARK_TAGS.has(token.tag) && !(token.tag === "code" && inside("pre"));
    const dropped =
      mark || opensItem || token.tag === "label" || token.attrs.class === "table-scroll";
    if (!isVoid(token.tag)) open.push({ tag: token.tag, dropped, filled: false });
    if (!dropped) flat.push(token);
  }
  expect(open).toEqual([]);

  let verbatim = 0;
  return flat.flatMap((token, index) => {
    if (token.kind === "open") {
      if (token.tag === "pre") verbatim += 1;
      const attrs = Object.entries(token.attrs)
        .filter(([name]) => !(token.tag === "th" && name === "scope"))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, value]) => `${name}=${value}`);
      return [`<${[token.tag, ...attrs].join(" ")}>`];
    }
    if (token.kind === "close") {
      if (token.tag === "pre") verbatim -= 1;
      return [`</${token.tag}>`];
    }
    if (token.kind !== "run") return [];
    const edge = (at: number) => {
      const near = flat[at];
      return near !== undefined && near.kind !== "run" && near.kind !== "text"
        ? BLOCK_TAGS.has(near.tag)
        : near === undefined;
    };
    let text = token.text;
    if (verbatim > 0) {
      const next = flat[index + 1];
      if (next?.kind === "close" && next.tag === "code") text = text.replace(/\n$/, "");
    } else {
      text = text.replace(/\s+/g, " ");
      if (edge(index - 1)) text = text.trimStart();
      if (edge(index + 1)) text = text.trimEnd();
    }
    return text === "" ? [] : [`${token.marks}:${text}`];
  });
}

async function renderNew(source: string, updates: readonly DocUpdate[] = []) {
  const { doc, notes } = fromMarkdown(source);
  return renderToStaticMarkup(
    createElement(DocView, {
      doc,
      outline: outline(doc),
      highlights: await highlightDoc(doc),
      notes: [...notes].map(([id, content]) => ({ id, content })),
      updates,
    }),
  );
}

describe("parity with the Markdown renderer", () => {
  test("covers every fixture", () => expect(files.length).toBeGreaterThanOrEqual(11));

  for (const file of files) {
    test(file, async () => {
      const old = (await renderEssay(body(file))).html;
      expect(normalised(await renderNew(body(file)))).toEqual(normalised(old));
    });
  }

  test("notes cited twice, tables, tasks, links, nesting and unknown code", async () => {
    const source = [
      "## Claim[^a]",
      "[site](https://e.com/x?a=1&b=2) and [mail](mailto:a@e.com), ~~gone~~ **bold *both*** `a<b>`",
      "Again[^a], other[^b]  \nbroken.",
      "| a | b | c |\n|:-|-:|:-:|\n| 1 |  | 3 |",
      "- [x] done\n- [ ] open",
      "1. one\n\n   two\n2. three\n   - deeper",
      "> quoted\n>\n> > twice",
      "```no-such-language\n<x>\n```",
      "```\n\nbare\n```",
      "---",
      "## Claim[^a]",
      "[^a]: First *note*.\n[^b]: Second [link](/x).",
    ].join("\n\n");
    const old = (await renderEssay(source)).html;
    const rendered = await renderNew(source);
    expect(normalised(rendered)).toEqual(normalised(old));
    expect(rendered).not.toContain("rel=");
    expect(old).not.toContain("rel=");
  });

  test("marks the changed passage where the old renderer marked it", async () => {
    const file = join("essays", "the-second-life-of-a-saved-link.md");
    const { front, body: source } = parseFrontMatter(read(file));
    const { html, headings } = await renderEssay(source);
    const { updates } = resolveUpdates(front.updates, headings);
    expect(updates.some((update) => update.placed)).toBe(true);
    const { doc } = fromMarkdown(source);
    const anchors = outline(doc).anchors;
    const blocks = [...walk(doc.blocks)].flatMap((v) => (v.kind === "block" ? [v.block] : []));
    const marks = updates.map((update): DocUpdate => {
      const block = blocks.find((b) => anchors.get(b.id) === update.section);
      return {
        anchor: updateAnchor(update.id),
        label: UPDATE_LABELS[update.type],
        date: { iso: update.date.slice(0, 10) },
        ...(update.placed && block ? { passage: { blockId: block.id } } : {}),
      };
    });
    expect(normalised(await renderNew(source, marks))).toEqual(
      normalised(markPassages(html, updates)),
    );
  });
});
