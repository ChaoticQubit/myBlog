import { describe, expect, test } from "bun:test";
import type { ShelfEntry } from "@myblog/ui/lib/shelf";
import { ShelfLog } from "@myblog/ui/ShelfLog";
import { renderToStaticMarkup } from "react-dom/server";

const entry = (over: Partial<ShelfEntry>): ShelfEntry => ({
  id: 1,
  kind: "book",
  title: "T",
  creator: null,
  url: null,
  note: null,
  startedOn: null,
  finishedOn: null,
  position: 0,
  ...over,
});

describe("ShelfLog", () => {
  test("renders untrusted text as text", () => {
    const html = renderToStaticMarkup(
      <ShelfLog entries={[entry({ title: "<script>x</script>", note: "<b>n</b>" })]} />,
    );
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;script&gt;");
  });

  test("links only https URLs", () => {
    const html = renderToStaticMarkup(
      <ShelfLog
        entries={[
          entry({ id: 1, title: "Safe", url: "https://example.com/a" }),
          entry({ id: 2, title: "Unsafe", url: "javascript:alert(1)" }),
          entry({ id: 3, title: "Plain", url: "http://example.com" }),
        ]}
      />,
    );
    expect(html).toContain('href="https://example.com/a"');
    expect(html.match(/<a /g)?.length).toBe(1);
  });

  test("groups by kind and says so when empty", () => {
    const html = renderToStaticMarkup(
      <ShelfLog entries={[entry({ kind: "film" }), entry({ id: 2, kind: "game" })]} />,
    );
    expect(html).toContain("Watching");
    expect(html).toContain("Playing");
    expect(html).not.toContain("Reading");
    expect(renderToStaticMarkup(<ShelfLog entries={[]} />)).toContain("Nothing on the shelf");
  });
});
