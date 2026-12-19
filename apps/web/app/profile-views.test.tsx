import { describe, expect, test } from "bun:test";
import type { Profile } from "@myblog/content/about";
import { renderToStaticMarkup } from "react-dom/server";
import { AboutView, ContactView, hasAbout, hasContact } from "./profile-views";

const EMPTY: Profile = { handles: [], body: "", unknownKeys: [], origin: "content" };

const FULL: Profile = {
  name: "Pat Example",
  shortBio: "Short bio.",
  longBio: "First paragraph.\n\nSecond paragraph.",
  handles: [{ label: "Code host", url: "https://code.example.invalid/pat" }],
  body: "",
  unknownKeys: [],
  origin: "content",
};

describe("hasAbout and hasContact", () => {
  test("an empty profile has neither page", () => {
    expect(hasAbout(EMPTY)).toBe(false);
    expect(hasContact(EMPTY, [])).toBe(false);
  });

  test("a name makes the about page, a handle or a link makes the contact page", () => {
    expect(hasAbout({ ...EMPTY, name: "Pat" })).toBe(true);
    expect(hasContact(FULL, [])).toBe(true);
    expect(hasContact(EMPTY, [{ kind: "web", label: "A", url: "https://a.invalid" }])).toBe(true);
  });
});

describe("AboutView", () => {
  test("shows every supplied fact", () => {
    const html = renderToStaticMarkup(
      <AboutView profile={FULL} html="<h2 id='x'>From the body</h2>" />,
    );
    expect(html).toContain("<h1");
    expect(html).toContain("Pat Example");
    expect(html).toContain("Short bio.");
    expect(html).toContain("<p>First paragraph.</p>");
    expect(html).toContain("<p>Second paragraph.</p>");
    expect(html).toContain("From the body");
    expect(html).toContain('href="https://code.example.invalid/pat"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain("Code host");
  });

  test("a name alone renders no bio, no body and no handles section", () => {
    const html = renderToStaticMarkup(<AboutView profile={{ ...EMPTY, name: "Pat" }} html="" />);
    expect(html).toContain("Pat");
    expect(html).not.toContain("reading-summary");
    expect(html).not.toContain("<ul");
    expect(html).not.toContain("<h2");
    expect(html).not.toContain("<p>");
  });

  test("text is escaped", () => {
    const html = renderToStaticMarkup(
      <AboutView profile={{ ...EMPTY, name: "<b>x</b>", shortBio: "<i>y</i>" }} html="" />,
    );
    expect(html).not.toContain("<b>x</b>");
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
  });

  test("holds no placeholder text", () => {
    const html = renderToStaticMarkup(<AboutView profile={{ ...EMPTY, name: "Pat" }} html="" />);
    expect(html).not.toMatch(/lorem|todo|coming soon|placeholder|your name/i);
  });

  test("a handle that is not an https URL stops the render", () => {
    const profile = { ...FULL, handles: [{ label: "Bad", url: "javascript:alert(1)" }] };
    expect(() => renderToStaticMarkup(<AboutView profile={profile} html="" />)).toThrow(
      "must be an https or mailto URL",
    );
  });
});

describe("ContactView", () => {
  test("shows links and handles, each section only when it has items", () => {
    const links = [
      { kind: "email", label: "Email", url: "mailto:pat@example.invalid" },
      { kind: "github", label: "Code", url: "https://code.example.invalid/pat" },
    ];
    const both = renderToStaticMarkup(<ContactView handles={FULL.handles} links={links} />);
    expect(both).toContain("<h1");
    expect(both).toContain('href="mailto:pat@example.invalid"');
    expect(both).toContain('href="https://code.example.invalid/pat"');
    expect(both).toContain("Code host");
    expect((both.match(/<ul/g) ?? []).length).toBe(2);
  });

  test("links alone render one list and no handles heading", () => {
    const links = [{ kind: "web", label: "Site", url: "https://a.invalid" }];
    const html = renderToStaticMarkup(<ContactView handles={[]} links={links} />);
    expect((html.match(/<ul/g) ?? []).length).toBe(1);
    expect(html).not.toContain("Elsewhere");
  });

  test("handles alone render one list", () => {
    const html = renderToStaticMarkup(<ContactView handles={FULL.handles} links={[]} />);
    expect((html.match(/<ul/g) ?? []).length).toBe(1);
  });

  test("a mailto link carries no rel or target", () => {
    const links = [{ kind: "email", label: "Mail", url: "mailto:a@a.invalid" }];
    const html = renderToStaticMarkup(<ContactView handles={[]} links={links} />);
    expect(html).not.toContain("rel=");
    expect(html).not.toContain("target=");
  });
});
