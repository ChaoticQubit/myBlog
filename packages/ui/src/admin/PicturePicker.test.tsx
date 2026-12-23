import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { unlabelledControls } from "../lib/label-check";
import { PictureForm } from "./ImagesScreen";
import type { LibraryPicture } from "./PictureLibrary";
import { chosenOf, PickerList, PicturePicker } from "./PicturePicker";

const variants = [{ width: 688, height: 459, src: "/media/a-688.webp" }];
const picture: LibraryPicture = {
  id: "a",
  version: "v",
  name: "Sample a",
  alt: "A sample shape",
  caption: null,
  width: 688,
  height: 459,
  variants,
  uses: [],
  live: false,
};
const nothing = () => {};

describe("what the picker hands back", () => {
  test("is the id, the words, the size and the addresses, trimmed as they are stored", () => {
    expect(chosenOf(picture)).toEqual({
      id: "a",
      alt: "A sample shape",
      caption: null,
      width: 688,
      height: 459,
      variants,
    });
    expect(chosenOf(picture, { alt: " Typed ", caption: " " })).toMatchObject({
      alt: "Typed",
      caption: null,
    });
  });
});

describe("the list in the picker", () => {
  const list = (pictures: readonly LibraryPicture[] | null, failed = false) =>
    renderToStaticMarkup(
      <PickerList
        pictures={pictures}
        failed={failed}
        uploads={[]}
        filter="all"
        onFilter={nothing}
        onFiles={nothing}
        onCancel={nothing}
        onDismiss={nothing}
        onChoose={nothing}
        onRetry={nothing}
      />,
    );

  test("shows the same grid and filter, and says what can be added", () => {
    const html = list([picture]);
    for (const words of ["Add images", "up to 25 MB each", "No description", "Not used"]) {
      expect(html).toContain(words);
    }
    expect(html).toContain('src="/media/a-688.webp"');
    expect(unlabelledControls(html)).toEqual([]);
  });

  test("says when it is reading, when it could not, and when there is nothing", () => {
    expect(list(null)).toContain("Reading the pictures.");
    expect(list(null, true)).toContain("The pictures could not be read.");
    expect(list(null, true)).toContain("Try again");
    expect(list([])).toContain("No pictures yet. Press Add images, or drop files here.");
  });

  test("is a dialog named for what it does", () => {
    const html = renderToStaticMarkup(<PicturePicker open onClose={nothing} onPick={nothing} />);
    expect(html).toContain("<dialog");
    expect(html).toContain("Choose a picture");
  });
});

describe("a picture with no description", () => {
  test("is offered its description first, with nothing to remove", () => {
    const html = renderToStaticMarkup(
      <PictureForm
        picture={{ ...picture, alt: "" }}
        saveUrl="/pictures/save"
        closer={{ current: nothing }}
        onSaved={nothing}
        onRemoved={nothing}
        onClose={nothing}
        onUse={nothing}
      />,
    );
    expect(html.indexOf("Description")).toBeLessThan(html.indexOf("Caption"));
    expect(html).not.toContain(">Name<");
    expect(html).toContain("Use this picture");
    expect(html).toContain("Back to the pictures");
    expect(html).not.toContain("Remove");
  });
});
