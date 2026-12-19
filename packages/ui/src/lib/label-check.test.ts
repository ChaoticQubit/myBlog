import { describe, expect, test } from "bun:test";
import { unlabelledControls } from "./label-check";

describe("unlabelledControls", () => {
  test("accepts a control whose label is tied by for and id and that has a placeholder", () => {
    const html =
      '<label for="a">Name</label><input id="a" name="n" placeholder="Ada" aria-describedby="h"/><p id="h">hint</p>';
    expect(unlabelledControls(html)).toEqual([]);
  });

  test("flags a control with only an aria-label", () => {
    const html = '<input id="a" name="n" placeholder="x" aria-label="Name"/>';
    expect(unlabelledControls(html)).toEqual([
      "input[name=n]: no visible label tied by for and id",
    ]);
  });

  test("flags a wrapping label with no for, a missing id, an empty label and a missing placeholder", () => {
    expect(
      unlabelledControls('<label>Name <input id="a" name="w" placeholder="x"/></label>'),
    ).toEqual(["input[name=w]: no visible label tied by for and id"]);
    expect(
      unlabelledControls(
        '<label for="a">Name</label><textarea name="t" placeholder="x"></textarea>',
      ),
    ).toEqual(["textarea[name=t]: no id"]);
    expect(
      unlabelledControls('<label for="a"> </label><input id="a" name="e" placeholder="x"/>'),
    ).toEqual(["input[name=e]: no visible label tied by for and id"]);
    expect(unlabelledControls('<label for="a">Name</label><input id="a" name="p"/>')).toEqual([
      "input[name=p]: no placeholder",
    ]);
  });

  test("needs no placeholder on a select, a checkbox, a file or a date, and skips hidden inputs and buttons", () => {
    const html = [
      '<label for="s">Type</label><select id="s" name="s"></select>',
      '<label for="c">On</label><input id="c" type="checkbox" name="c"/>',
      '<label for="f">File</label><input id="f" type="file" name="f"/>',
      '<label for="d">Day</label><input id="d" type="date" name="d"/>',
      '<input type="hidden" name="h"/><button type="submit">Save</button><input type="submit" value="Go"/>',
    ].join("");
    expect(unlabelledControls(html)).toEqual([]);
  });

  test("flags a hint that points at an id that is not there", () => {
    const html =
      '<label for="a">Name</label><input id="a" name="n" placeholder="x" aria-describedby="gone"/>';
    expect(unlabelledControls(html)).toEqual(["input[name=n]: hint gone is missing"]);
  });

  test("reads a quoted greater-than sign inside an attribute", () => {
    const html = '<label for="a">Name</label><input id="a" name="n" placeholder="a > b"/>';
    expect(unlabelledControls(html)).toEqual([]);
  });
});
