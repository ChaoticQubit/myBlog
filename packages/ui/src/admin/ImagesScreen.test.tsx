import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { unlabelledControls } from "../lib/label-check";
import { ImagesScreen, PictureForm, removalWords } from "./ImagesScreen";
import {
  countLine,
  filtered,
  type LibraryPicture,
  PictureGrid,
  UploadList,
} from "./PictureLibrary";

const picture = (id: string, over: Partial<LibraryPicture> = {}): LibraryPicture => ({
  id,
  version: "v",
  name: `Sample ${id}`,
  alt: "A sample shape",
  caption: null,
  width: 1200,
  height: 800,
  variants: [
    { width: 688, height: 459, src: `/media/${id}-688.webp` },
    { width: 1200, height: 800, src: `/media/${id}-1200.webp` },
  ],
  uses: [],
  live: false,
  ...over,
});
const essay = { kind: "essay", title: "An essay", place: "body" } as const;
const nothing = () => {};
const urls = {
  listUrl: "/pictures/list",
  uploadUrl: "/pictures/upload",
  saveUrl: "/pictures/save",
};
const screen = (pictures: LibraryPicture[]) =>
  renderToStaticMarkup(<ImagesScreen pictures={pictures} {...urls} />);
const form = (over: Partial<LibraryPicture> = {}) =>
  renderToStaticMarkup(
    <PictureForm
      picture={picture("a", over)}
      saveUrl="/pictures/save"
      closer={{ current: nothing }}
      onSaved={nothing}
      onRemoved={nothing}
      onClose={nothing}
    />,
  );

describe("the head of the screen", () => {
  test("counts the pictures and the ones with no description", () => {
    expect(countLine([])).toBe("No pictures yet");
    expect(countLine([picture("a")])).toBe("1 picture, described");
    expect(countLine([picture("a", { alt: " " })])).toBe("1 picture, with no description");
    expect(countLine([picture("a"), picture("b")])).toBe("2 pictures, all described");
    expect(countLine([picture("a"), picture("b", { alt: "" })])).toBe(
      "2 pictures, 1 with no description",
    );
  });

  test("has one primary button, says what can be added and keeps the order it was given", () => {
    const html = screen([picture("b"), picture("a")]);
    expect(html.match(/data-kind="primary"/g)).toHaveLength(1);
    expect(html).toContain("Add images");
    expect(html).toContain("JPEG, PNG, WebP or AVIF, up to 25 MB each");
    expect(html).toContain('accept="image/jpeg,image/png,image/webp,image/avif"');
    expect(html.indexOf("Sample b")).toBeLessThan(html.indexOf("Sample a"));
    expect(unlabelledControls(html)).toEqual([]);
  });

  test("an empty library says what to do, with the button", () => {
    const html = screen([]);
    expect(html).toContain("No pictures yet. Press Add images, or drop files on this page.");
    expect(html.match(/Add images<\/button>/g)).toHaveLength(2);
  });
});

describe("the grid", () => {
  const all = [
    picture("plain", { uses: [essay], live: true }),
    picture("bare", { alt: "", uses: [essay] }),
    picture("spare"),
  ];

  test("filters by missing description and by not being used", () => {
    const ids = (filter: Parameters<typeof filtered>[1]) =>
      filtered(all, filter).map((each) => each.id);
    expect(ids("all")).toEqual(["plain", "bare", "spare"]);
    expect(ids("undescribed")).toEqual(["bare"]);
    expect(ids("unused")).toEqual(["spare"]);
  });

  test("tags what is missing, live and unused, and shows the smallest stored size", () => {
    const one = (entry: LibraryPicture) =>
      renderToStaticMarkup(<PictureGrid pictures={[entry]} onOpen={nothing} />);
    expect(one(all[0] as LibraryPicture)).toContain(">Live<");
    expect(one(all[0] as LibraryPicture)).not.toContain("Not used");
    expect(one(all[1] as LibraryPicture)).toContain("No description");
    expect(one(all[2] as LibraryPicture)).toContain("Not used");
    expect(one(all[2] as LibraryPicture)).toContain('src="/media/spare-688.webp"');
    expect(() => one(picture("none", { variants: [] }))).toThrow("at least one size");
  });
});

describe("the files being added", () => {
  test("shows each with its progress, its words and what can be done", () => {
    const html = renderToStaticMarkup(
      <UploadList
        uploads={[
          { key: 1, name: "a.png", state: "there", share: 1, words: "Already there.", id: "a" },
          { key: 2, name: "b.gif", state: "refused", share: 0, words: "GIF files are not taken." },
          { key: 3, name: "c.png", state: "sending", share: 0.4, words: "" },
          { key: 4, name: "d.png", state: "waiting", share: 0, words: "" },
        ]}
        pictures={[picture("a")]}
        onCancel={nothing}
        onDismiss={nothing}
        onShow={nothing}
      />,
    );
    expect(html).toContain("Already there.");
    expect(html).toContain("Show it");
    expect(html).toContain('src="/media/a-688.webp"');
    expect(html).toContain("GIF files are not taken.");
    expect(html).toContain("Sending, 40%");
    expect(html).toContain('value="40"');
    expect(html).toContain("Waiting");
    expect(html.match(/>Cancel</g)).toHaveLength(2);
    expect(html).not.toContain("Clear list");
    expect(unlabelledControls(html)).toEqual([]);
  });
});

describe("one picture", () => {
  test("shows its fields, its size and each place that uses it", () => {
    const html = form({
      uses: [essay, { kind: "essay", title: "Another", place: "social image" }],
      live: true,
    });
    for (const words of [
      "Name",
      "Description",
      "cannot see",
      "Caption",
      "1200 × 800 pixels",
      "Essay “An essay”, in the text",
      "Essay “Another”, as its social image",
      "The live site shows it.",
      "Done",
      "Remove",
    ]) {
      expect(html).toContain(words);
    }
    expect(unlabelledControls(html)).toEqual([]);
    expect(form()).toContain("Nowhere yet.");
  });

  test("asks before removing, and refuses in words while it is used", () => {
    expect(removalWords(picture("a", { uses: [essay] }))).toEqual({
      refused:
        "Still used, so it is not removed. Take it out of these first: Essay “An essay”, in the text.",
    });
    expect(removalWords(picture("a", { live: true }))).toEqual({
      question:
        "Remove this picture? Only the live site shows it now. It leaves the site at the next Make it live.",
    });
    expect(removalWords(picture("a"))).toEqual({
      question: "Remove this picture? The site does not show it.",
    });
  });
});
