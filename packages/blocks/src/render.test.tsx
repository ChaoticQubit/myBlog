import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import { renderToStaticMarkup } from "react-dom/server";
import { validDoc } from "./doc.arbitrary";
import {
  highlightDoc,
  MAX_HIGHLIGHT_BLOCK_CHARS,
  MAX_HIGHLIGHT_DOC_CHARS,
  MAX_HIGHLIGHT_LINE_CHARS,
} from "./highlight";
import { ids, tokens } from "./html.testing";
import { type Block, type Doc, type Inline, walk } from "./model";
import { outline } from "./outline";
import { parseDoc } from "./parse";
import { type DocImage, DocView, type DocViewProps } from "./render";
import { plainText } from "./text";

function parsed(...blocks: readonly object[]): Doc {
  const result = parseDoc({
    version: 1,
    blocks: blocks.map((block, index) => ({ id: `b${index + 1}`, ...block })),
  });
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.doc;
}

type Rest = Omit<DocViewProps, "doc" | "outline">;

const show = (doc: Doc, rest: Rest = {}) =>
  renderToStaticMarkup(<DocView doc={doc} outline={outline(doc)} {...rest} />);
const html = (block: object, rest: Rest = {}) => show(parsed(block), rest);

const text = (value: string, ...marks: string[]) =>
  marks.length === 0 ? { type: "text", text: value } : { type: "text", text: value, marks };
const note = (noteId: string) => ({ type: "note", noteId });
const link = (href: string, ...content: object[]) => ({ type: "link", href, content });
const paragraph = (...content: object[]) => ({ type: "paragraph", content });
const heading = (value: string, level = 2) => ({
  type: "heading",
  level,
  content: [text(value)],
});

const mark = (anchor: string, blockId?: string) => ({
  anchor,
  label: "Correction",
  date: { iso: "2026-12-01" },
  ...(blockId ? { passage: { blockId } } : {}),
});

const photo: DocImage = {
  alt: "asset alt",
  variants: [
    { width: 480, height: 270, src: "/media/a-480.webp" },
    { width: 960, height: 540, src: "/media/a-960.webp" },
  ],
};
const picture = (assetId: string, more: object = {}) => ({
  type: "image",
  assetId,
  alt: "A boat",
  size: "text",
  ...more,
});

describe("blocks", () => {
  test("heading takes the outline's anchor", () => {
    expect(show(parsed(heading("Same"), heading("Same", 3)))).toBe(
      '<h2 id="same">Same</h2><h3 id="same-2">Same</h3>',
    );
  });

  test("lists keep their style and nest", () => {
    const item = { content: [text("a")], children: [{ id: "c", ...paragraph(text("b")) }] };
    expect(html({ type: "list", style: "number", items: [item] })).toBe(
      "<ol><li>a<p>b</p></li></ol>",
    );
    expect(html({ type: "list", style: "bullet", items: [] })).toBe("<ul></ul>");
  });

  test("each task has a label that names its disabled box", () => {
    const out = html({ type: "tasks", items: [{ checked: true, content: [text("ship")] }] });
    expect(out).toBe(
      '<ul class="contains-task-list"><li class="task-list-item"><label><input type="checkbox" disabled="" checked=""/> ship</label></li></ul>',
    );
  });

  test("a quote names its source outside the quoted text", () => {
    const children = [{ id: "c", ...paragraph(text("said")) }];
    expect(html({ type: "quote", children })).toBe("<blockquote><p>said</p></blockquote>");
    expect(html({ type: "quote", children, cite: "Ada" })).toBe(
      '<figure class="quote"><blockquote><p>said</p></blockquote><figcaption><cite>Ada</cite></figcaption></figure>',
    );
  });

  test("a callout says its tone to a screen reader", () => {
    const children = [{ id: "c", ...paragraph(text("careful")) }];
    expect(html({ type: "callout", tone: "warning", children })).toBe(
      '<div class="callout callout-warning" role="note" aria-label="Warning"><p>careful</p></div>',
    );
  });

  test("a divider", () => expect(html({ type: "divider" })).toBe("<hr/>"));

  test("a table aligns its columns, scopes its headers and can be reached by keyboard", () => {
    const out = html({
      type: "table",
      align: ["right", null],
      header: [[text("a")], [text("b")]],
      rows: [[[text("1")], [text("2")]]],
    });
    expect(out).toBe(
      '<div class="table-scroll" role="group" aria-label="Table" tabindex="0"><table><thead><tr><th scope="col" align="right">a</th><th scope="col">b</th></tr></thead><tbody><tr><td align="right">1</td><td>2</td></tr></tbody></table></div>',
    );
  });
});

describe("inline content", () => {
  test("marks nest in one order", () => {
    expect(html(paragraph(text("x", "code", "strike", "italic", "bold")))).toBe(
      "<p><strong><em><del><code>x</code></del></em></strong></p>",
    );
  });

  test("links carry no rel, as the old renderer gives none, and breaks break", () => {
    const out = html(
      paragraph(link("https://e.com", text("out")), { type: "break" }, link("/in", text("in"))),
    );
    expect(out).toBe('<p><a href="https://e.com">out</a><br/><a href="/in">in</a></p>');
  });

  test("hostile text is shown as text", () => {
    const hostile = '<script>alert(1)</script><img src=x onerror="a">&amp;';
    const out = show(
      parsed(
        paragraph(text(hostile)),
        { type: "code", language: "html", code: hostile, caption: hostile },
        picture("none", { alt: hostile }),
      ),
    );
    expect(out).not.toContain("<script");
    expect(out).not.toContain("<img");
    const shown = tokens(out).flatMap((t) => (t.kind === "text" ? [t.text] : []));
    expect(shown).toEqual([hostile, hostile, hostile, hostile]);
  });

  for (const href of ["javascript:alert(1)", "data:text/html,x", "//e.com", " https://e.com"]) {
    test(`refuses to render a forged link to ${href}`, () => {
      const forged = {
        version: 1,
        blocks: [{ id: "b1", type: "paragraph", content: [link(href, text("x"))] }],
      } as unknown as Doc;
      expect(() => show(forged)).toThrow("safe to follow");
    });
  }

  test("trips on an inline type it does not know", () => {
    const forged = {
      version: 1,
      blocks: [{ id: "b1", type: "paragraph", content: [{ type: "marquee" }] }],
    } as unknown as Doc;
    expect(() => show(forged)).toThrow("unknown inline type marquee");
  });
});

describe("code", () => {
  const block = { type: "code", language: "rust", code: "let x = 1; // <b>\nx" };

  test("is coloured by class with a caption and can be scrolled by keyboard", async () => {
    const doc = parsed({ ...block, caption: "Resume" });
    const out = show(doc, { highlights: await highlightDoc(doc) });
    expect(out).toContain('<figure class="code-block"><pre class="shiki" tabindex="0">');
    expect(out).toContain('<code class="language-rust"><span class="line">');
    expect(out).toContain('<span class="tok-keyword">let</span>');
    expect(out).toContain("<figcaption>Resume</figcaption>");
    expect(out).not.toContain("style=");
  });

  test("stays plain in an unknown language, with none, or without highlights", async () => {
    for (const language of ["no-such-language", "text", null]) {
      const doc = parsed({ ...block, language });
      expect((await highlightDoc(doc)).size).toBe(0);
    }
    expect(html(block)).toBe(
      '<pre tabindex="0"><code class="language-rust">let x = 1; // &lt;b&gt;\nx</code></pre>',
    );
  });

  test("leaves a block past the size bound, or past the document's budget, plain", async () => {
    const code = (length: number) => ({ type: "code", language: "ts", code: "a".repeat(length) });
    expect((await highlightDoc(parsed(code(MAX_HIGHLIGHT_BLOCK_CHARS + 1)))).size).toBe(0);
    const many = MAX_HIGHLIGHT_DOC_CHARS / MAX_HIGHLIGHT_BLOCK_CHARS;
    const blocks = Array.from({ length: many + 1 }, () => code(MAX_HIGHLIGHT_BLOCK_CHARS));
    expect((await highlightDoc(parsed(...blocks))).size).toBe(many);
  });

  test("does not tokenize a very long line", async () => {
    const source = `const a = "${"x".repeat(MAX_HIGHLIGHT_LINE_CHARS)}";`;
    const doc = parsed({ type: "code", language: "ts", code: source });
    expect([...(await highlightDoc(doc)).values()]).toEqual([[[{ text: source }]]]);
  });

  test("keeps every character of odd line endings", async () => {
    const doc = parsed({ type: "code", language: "ts", code: "\ta\r\nb\rc\n\n" });
    expect(() => show(doc, {})).not.toThrow();
    const highlights = await highlightDoc(doc);
    expect(() => show(doc, { highlights })).not.toThrow();
  });

  test("trips on highlighting made from other code", async () => {
    const highlights = await highlightDoc(parsed(block));
    expect(() => html({ ...block, code: "other" }, { highlights })).toThrow("spell its code");
  });

  test("the renderer a browser may load holds no highlighter", async () => {
    const build = await Bun.build({
      entrypoints: [`${import.meta.dir}/render.tsx`],
      external: ["react", "react/*", "node:*"],
    });
    expect(build.success).toBe(true);
    const out = await build.outputs[0]?.text();
    expect(out).toContain("function DocView");
    expect(out).not.toContain("shiki/");
    expect(out).not.toContain("createHighlighter");
  });
});

describe("images and embeds", () => {
  test("an image has every width and its size, and is lazy", () => {
    const out = html(picture("a", { caption: "At sea" }), { images: { a: photo } });
    expect(out).toContain('src="/media/a-960.webp"');
    expect(out).toContain('srcSet="/media/a-480.webp 480w, /media/a-960.webp 960w"');
    expect(out).toContain('sizes="(min-width: 46rem) 43rem, 100vw"');
    expect(out).toContain('width="960" height="540" alt="A boat" loading="lazy"');
    expect(out).toContain("<figcaption>At sea</figcaption>");
  });

  test("only the first image of the first document is eager", () => {
    const doc = parsed(picture("a"), picture("a", { size: "wide" }));
    const out = show(doc, { images: { a: photo }, eagerFirstImage: true });
    expect([...out.matchAll(/loading="(\w+)"/g)].map((m) => m[1])).toEqual(["eager", "lazy"]);
    expect(out).toContain('class="image image-wide"');
    expect(out).toContain('sizes="100vw"');
  });

  test("the asset's own alt and caption fill what the block leaves empty", () => {
    const out = html(picture("a", { alt: "" }), { images: { a: { ...photo, caption: "Own" } } });
    expect(out).toContain('alt="asset alt"');
    expect(out).toContain("<figcaption>Own</figcaption>");
  });

  test("a missing image shows its alt text", () => {
    for (const assetId of ["gone", "constructor", "__proto__"]) {
      expect(html(picture(assetId), { images: { a: photo } })).toBe(
        '<figure class="image image-text"><span class="image-missing">A boat</span></figure>',
      );
    }
    expect(html(picture("a"), { images: { a: { alt: "", variants: [] } } })).toContain("A boat");
  });

  for (const [provider, src] of [
    ["youtube", "https://www.youtube-nocookie.com/embed/abc_-1"],
    ["vimeo", "https://player.vimeo.com/video/abc_-1?dnt=1"],
  ]) {
    test(`a ${provider} embed is a fenced frame`, () => {
      const out = html({ type: "embed", provider, videoId: "abc_-1", title: "Talk" });
      expect(out).toContain(`src="${src}" title="Talk"`);
      expect(out).toContain('loading="lazy"');
      expect(out).toContain('sandbox="allow-scripts allow-same-origin allow-presentation"');
      expect(out).toContain('referrerPolicy="strict-origin-when-cross-origin"');
    });
  }
});

describe("notes", () => {
  const doc = parsed(paragraph(text("A"), note("x"), note("y")), paragraph(note("x")));

  test("writes the markup the margin notes read", () => {
    const notes = [
      { id: "x", number: 1, content: [text("First") as Inline] },
      { id: "y", number: 2, label: "A source" },
    ];
    const out = show(doc, { notes });
    expect(out).toContain(
      '<sup><a href="#user-content-fn-x" id="user-content-fnref-x" data-footnote-ref="" aria-describedby="footnote-label">1</a></sup>',
    );
    expect(out).toContain('id="user-content-fnref-x-2"');
    expect(out).toContain('<section data-footnotes="" class="footnotes">');
    expect(out).toContain('<h2 class="sr-only" id="footnote-label">Footnotes</h2>');
    expect(out).toContain('<li id="user-content-fn-x"><p>First <a href="#user-content-fnref-x"');
    expect(out).toContain('<li id="user-content-fn-y"><p>A source <a ');
    expect(out).toContain('aria-label="Back to reference 1-2"');
    expect(out.indexOf('id="user-content-fn-x"')).toBeLessThan(
      out.indexOf('id="user-content-fn-y"'),
    );
  });

  test("a cited note nobody passed still has its entry and way back", () => {
    expect(show(doc)).toContain('<li id="user-content-fn-y"><p><a href="#user-content-fnref-y"');
  });

  test("no citation, no list, whatever notes are passed", () => {
    expect(html(paragraph(text("a")), { notes: [{ id: "x" }] })).toBe("<p>a</p>");
  });

  test("a note cited inside a note links to it without a second anchor", () => {
    const notes = [{ id: "x", content: [note("y") as Inline, note("unknown") as Inline] }];
    const out = show(doc, { notes });
    expect(out).toContain('<p><sup><a href="#user-content-fn-y">2</a></sup> <a ');
    expect(new Set(ids(out)).size).toBe(ids(out).length);
  });

  test("trips when a note carries another number than the text gives it", () => {
    expect(() => show(doc, { notes: [{ id: "x", number: 2 }] })).toThrow("number the text gives");
  });

  test("ids stay unique when a note is named like another's repeat or a heading", () => {
    const clash = parsed(
      heading("Footnote label"),
      heading("User content fn a"),
      heading("User content fnref a 2"),
      paragraph(note("a"), note("a"), note("a-2"), note("A"), note("a-2")),
    );
    const found = ids(show(clash));
    expect(new Set(found).size).toBe(found.length);
    expect(found).toContain("user-content-fnref-a.2");
    expect(found).toContain("user-content-fnref-a-2");
  });
});

describe("updates and templates", () => {
  const doc = parsed(heading("Claim"), {
    type: "quote",
    children: [{ id: "inner", ...paragraph(text("q")) }],
  });
  test("marks a passage by block id, at any depth, and lists none for the whole essay", () => {
    const updates = [mark("update_a", "inner"), mark("update_b", "inner"), mark("update_c")];
    const out = show(doc, { updates });
    expect(out).toContain(
      '<p>q</p><p class="update-mark"><a href="#update_a">Correction on 2026-12-01: read what changed</a></p><p class="update-mark"><a href="#update_b">',
    );
    expect(out).not.toContain("update_c");
  });

  test("trips on a passage the document does not have", () => {
    expect(() => show(doc, { updates: [mark("update_a", "gone")] })).toThrow("mark a block");
  });

  test("trips on an outline that lacks a heading", () => {
    const empty = outline(parsed());
    expect(() => renderToStaticMarkup(<DocView doc={doc} outline={empty} />)).toThrow(
      "outline must hold",
    );
  });

  test("a template replaces one element and keeps the rest and the marks", () => {
    const out = show(doc, {
      updates: [mark("update_a", "b1")],
      components: {
        heading: ({ anchor, children }) => (
          <h2 className="fancy" id={anchor}>
            {children}
          </h2>
        ),
      },
    });
    expect(out).toContain('<h2 class="fancy" id="claim">Claim</h2><p class="update-mark">');
    expect(out).toContain("<blockquote><p>q</p></blockquote>");
  });
});

function visible(out: string): string {
  const open: boolean[] = [];
  let found = "";
  for (const token of tokens(out)) {
    const hidden = open.at(-1) ?? false;
    if (token.kind === "text") found += hidden ? "" : token.text;
    else if (token.kind === "close") open.pop();
    else if (token.tag === "img") found += token.attrs.alt ?? "";
    else if (token.tag === "br" || token.tag === "hr" || token.tag === "input") continue;
    else if (token.tag !== "link") {
      const extra =
        token.tag === "sup" ||
        "data-footnotes" in token.attrs ||
        token.attrs.class === "update-mark";
      if (token.tag === "iframe" && !hidden) found += token.attrs.title ?? "";
      open.push(hidden || extra);
    }
  }
  return found.replace(/\s+/g, "");
}

describe("any valid document", () => {
  test("renders, reads as its plain text and never repeats an id", async () => {
    await fc.assert(
      fc.asyncProperty(validDoc, async (value) => {
        const result = parseDoc(value);
        if (!result.ok) throw new Error(JSON.stringify(result.problems));
        const { doc } = result;
        const images: Record<string, DocImage> = {};
        const cited = new Set<string>();
        const blocks: Block[] = [];
        const refs = (content: readonly Inline[]) => {
          for (const inline of content) {
            if (inline.type === "note") cited.add(inline.noteId);
            if (inline.type === "link") refs(inline.content);
          }
        };
        for (const visit of walk(doc.blocks)) {
          if (visit.kind === "inline") refs(visit.content);
          if (visit.kind !== "block") continue;
          blocks.push(visit.block);
          if (visit.block.type === "image" && blocks.length % 2 === 0) {
            images[visit.block.assetId] = { alt: "", variants: photo.variants };
          }
        }
        const out = show(doc, {
          images,
          notes: [...cited].map((id) => ({ id, content: [{ type: "text", text: "n" }] })),
          updates: blocks.map((block) => mark(`update_${block.id}`, block.id)),
          highlights: await highlightDoc(doc),
        });
        const found = ids(out);
        expect(new Set(found).size).toBe(found.length);
        expect(visible(out)).toBe(plainText(doc).replace(/\s+/g, ""));
      }),
      { numRuns: 300 },
    );
  }, 60_000);
});
