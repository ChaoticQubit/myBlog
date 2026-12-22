import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { FrameView, type MenuGroup } from "./AdminFrame";

const groups: MenuGroup[] = [
  { items: [{ href: "/", label: "Overview", icon: "home" }] },
  {
    label: "Content",
    items: [
      { href: "/writing", label: "Writing", icon: "writing" },
      { href: "/shelf", label: "Shelf", icon: "shelf", off: true },
    ],
  },
];

const view = (props: Partial<Parameters<typeof FrameView>[0]> = {}) =>
  renderToStaticMarkup(
    <FrameView pathname="/writing/new" groups={groups} database="up" {...props}>
      <p>page body</p>
    </FrameView>,
  );

describe("the admin frame", () => {
  test("marks only the current section, for a page below it too", () => {
    const html = view();
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toContain('href="/writing" aria-current="page"');
    expect(view({ pathname: "/" })).toContain('href="/" aria-current="page"');
    expect(view({ pathname: "/nope" })).not.toContain("aria-current");
  });

  test("offers a skip link, a menu button and the named slot", () => {
    const html = view({ actions: <button type="button">Ship</button> });
    expect(html).toContain('href="#admin-content"');
    expect(html).toContain('id="admin-content"');
    expect(html).toContain('aria-expanded="false" aria-controls="admin-menu"');
    expect(html).toContain('<div class="adm-actions"><button type="button">Ship</button></div>');
  });

  test("keeps an off section linked and says it is off", () => {
    expect(view()).toMatch(/href="\/shelf"[\s\S]*?<em>Off<\/em><\/a>/);
    expect(view().match(/<em>Off<\/em>/g)).toHaveLength(1);
  });

  test("says in words whether the database answers", () => {
    expect(view()).toContain("Database connected");
    expect(view({ database: "down" })).toContain("Database not answering");
    expect(view()).not.toContain('role="status"');
  });

  test("shows an unread settings line and keeps the page", () => {
    const html = view({ settingsUnread: true });
    expect(html).toContain('role="alert"');
    expect(html).toContain("could not be read");
    expect(html).toContain("page body");
  });

  test("a refused connection shows why and withholds the page", () => {
    const html = view({ refusal: "the admin must point at a local host" });
    expect(html).toContain("the admin must point at a local host");
    expect(html).not.toContain("page body");
  });

  test("trips on two menu entries with one address", () => {
    const twice = [{ items: [groups[0]?.items[0], groups[0]?.items[0]] }] as MenuGroup[];
    expect(() => view({ groups: twice })).toThrow("one address");
  });
});
