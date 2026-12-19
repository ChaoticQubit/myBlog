import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { unlabelledControls } from "./lib/label-check";
import { ProfileForm } from "./ProfileForm";

const values = {
  name: "Sample Person",
  shortBio: "A synthetic profile.",
  longBio: "One.\n\nTwo.",
  body: "## Sample",
  handles: [{ label: "Sample code host", url: "https://code.example.invalid/sample-person" }],
};
const limits = { handles: 10, contacts: 20 };
const contacts = {
  rows: [{ kind: "github", label: "Sample", url: "https://github.com/sample", public: true }],
  token: "t",
  kinds: ["email", "github", "web"],
};

describe("ProfileForm", () => {
  test("every control has a visible label tied by for and id, and a placeholder", () => {
    const html = renderToStaticMarkup(
      <ProfileForm
        displayedTarget="local"
        token="x"
        values={values}
        contacts={contacts}
        limits={limits}
      />,
    );
    expect(unlabelledControls(html)).toEqual([]);
  });

  test("names each repeating field after what it is and offers Add and Remove", () => {
    const html = renderToStaticMarkup(
      <ProfileForm
        displayedTarget="local"
        token="x"
        values={values}
        contacts={contacts}
        limits={limits}
      />,
    );
    for (const text of [
      "Text shown on the site",
      "Link",
      "Type",
      "Add a handle",
      "Add a contact link",
      "Remove handle 1",
      "Remove contact link 1",
      'placeholder="https://github.com/your-name"',
      'placeholder="GitHub"',
    ]) {
      expect(html).toContain(text);
    }
  });

  test("omits the contact links when the database could not be read", () => {
    const html = renderToStaticMarkup(
      <ProfileForm displayedTarget="local" token="x" values={values} limits={limits} />,
    );
    expect(html).not.toContain("contactKind");
    expect(unlabelledControls(html)).toEqual([]);
  });
});
