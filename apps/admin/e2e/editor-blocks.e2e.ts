import { expect, type Page, test } from "@playwright/test";
import {
  axe,
  clearPictures,
  dock,
  end,
  menu,
  open,
  paste,
  picture,
  refused,
  saved,
  text,
  tool,
  underPolicy,
} from "./editor-rig.ts";

underPolicy();

const PREFIX = "e2e-editor-block";
test.beforeEach(() => clearPictures(PREFIX));
test.afterAll(() => clearPictures(PREFIX));

const blocks = async (page: Page) => (await saved(page)).blocks;
const find = async (page: Page, type: string) =>
  (await blocks(page)).find((block) => block.type === type);

async function add(page: Page, name: string) {
  await tool(page, "Add").click();
  await menu(page).getByRole("option", { name, exact: true }).click();
}

const field = (page: Page, label: string) => dock(page).getByRole("textbox", { name: label });
const press = (page: Page, name: string) =>
  dock(page).getByRole("button", { name, exact: true }).click();

test("a picture from the library: description, caption, width and removal", async ({ page }) => {
  await open(page, "line");
  await end(page);
  await page.keyboard.press("Enter");
  await add(page, "Picture");
  const drawer = page.getByRole("dialog");
  await drawer.locator('input[type="file"]').setInputFiles(await picture(`${PREFIX} new`, "#246"));
  await drawer.locator(".adm-images-grid button").filter({ hasText: PREFIX }).click();
  await drawer.getByRole("textbox", { name: /^Description/ }).fill("A circle");
  await drawer.getByRole("button", { name: "Use this picture" }).click();
  await expect(drawer).toBeHidden();
  const image = text(page).getByRole("img", { name: "A circle" });
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))
    .toBe(true);
  expect(await find(page, "image")).toMatchObject({ alt: "A circle", size: "text" });

  await image.click();
  await field(page, "Description").press("End");
  await field(page, "Description").pressSequentially(" on blue");
  await field(page, "Description").press("Home");
  await field(page, "Description").pressSequentially("Just ");
  await field(page, "Caption").pressSequentially("The caption");
  await press(page, "Wide");
  await axe(page, "picture settings");
  expect(await find(page, "image")).toMatchObject({
    alt: "Just A circle on blue",
    caption: "The caption",
    size: "wide",
  });
  await field(page, "Caption").fill("");
  expect(await find(page, "image")).not.toHaveProperty("caption");
  await press(page, "Remove picture");
  expect(await find(page, "image")).toBeUndefined();
});

test("a video: the address is read, the title is required", async ({ page }) => {
  await open(page, "line");
  await end(page);
  await page.keyboard.press("Enter");
  await page.keyboard.type("/video");
  await page.keyboard.press("Enter");
  await expect(field(page, "YouTube or Vimeo address")).toBeFocused();
  await page.keyboard.type("https://example.com/film");
  await page.keyboard.press("Enter");
  await expect(dock(page)).toContainText("Paste the address of a public YouTube or Vimeo video.");
  await expect(dock(page)).toContainText("Give the video a title.");
  await axe(page, "video form with problems");
  expect(await find(page, "embed")).toBeUndefined();
  await field(page, "YouTube or Vimeo address").fill("https://youtu.be/aqz-KE-bpKQ");
  await field(page, "Video title").fill("A short film");
  await press(page, "Add video");
  await expect(text(page)).toContainText("A short film");
  expect(await find(page, "embed")).toMatchObject({
    provider: "youtube",
    videoId: "aqz-KE-bpKQ",
    title: "A short film",
  });
  await text(page).getByText("A short film").click();
  await field(page, "YouTube or Vimeo address").fill("vimeo.com/76979871");
  await field(page, "Video title").fill("Another");
  await press(page, "Save video");
  expect(await find(page, "embed")).toMatchObject({ provider: "vimeo", title: "Another" });
  await text(page).getByText("Another").click();
  await press(page, "Remove video");
  expect(await find(page, "embed")).toBeUndefined();
});

test("a code block's language and caption, a box's kind and a quote's source", async ({ page }) => {
  await open(page, "full");
  await text(page).getByText("const one = 1;").click();
  await field(page, "Language").fill("type script");
  await expect(dock(page)).toContainText("Use letters, numbers");
  await field(page, "Language").fill("js");
  await field(page, "Caption").pressSequentially("A constant");
  await axe(page, "code settings");
  expect(await find(page, "code")).toMatchObject({ language: "js", caption: "A constant" });
  await field(page, "Language").fill("");
  expect(await find(page, "code")).toMatchObject({ language: null });

  await text(page).getByText("A tip.").click();
  await press(page, "Warning");
  await axe(page, "box settings");
  expect(await find(page, "callout")).toMatchObject({ tone: "warning" });

  await open(page, "mock");
  await text(page).getByText("quoted").click();
  await field(page, "Who said it").pressSequentially("A sample author");
  await axe(page, "quote settings");
  expect(await find(page, "quote")).toMatchObject({ cite: "A sample author" });
});

test("a table: rows and columns added and removed, one column aligned", async ({ page }) => {
  await open(page, "full");
  await text(page).getByText("Pears").click();
  await press(page, "Row below");
  await press(page, "Column right");
  await press(page, "Right");
  await axe(page, "table settings");
  let table = await find(page, "table");
  expect(table).toMatchObject({ align: ["right", null, "right"] });
  expect(table?.type === "table" && table.rows.length).toBe(2);
  await text(page).getByText("Pears").click();
  await press(page, "Row above");
  await press(page, "Column left");
  table = await find(page, "table");
  expect(table?.type === "table" && [table.header.length, table.rows.length]).toEqual([4, 3]);
  await text(page).getByText("Pears").click();
  await press(page, "Remove row");
  await text(page).getByText("Name").click();
  await press(page, "Remove column");
  await text(page).getByText("Count").click();
  await press(page, "Auto");
  table = await find(page, "table");
  expect(table?.type === "table" && [table.header.length, table.rows.length]).toEqual([3, 2]);
  await text(page).getByText("Count").click();
  await press(page, "Remove table");
  expect(await find(page, "table")).toBeUndefined();
});

test("the settings of a table are reached and used without a mouse", async ({ page }) => {
  await open(page, "full");
  await text(page).getByText("Pears").click();
  await page.keyboard.press("Alt+F9");
  await expect(dock(page).getByRole("button", { name: "Row above" })).toBeFocused();
  await page.keyboard.press("Enter");
  const table = await find(page, "table");
  expect(table?.type === "table" && table.rows.length).toBe(2);
});

test("an address with a password pasted over words never becomes a link", async ({ page }) => {
  await open(page, "line");
  await end(page);
  await page.keyboard.press("Shift+Home");
  await paste(page, { "text/plain": "https://user:pass@example.com" });
  expect(JSON.stringify(await blocks(page))).not.toContain('"type":"link"');
});

test("a link: added by key, refused in plain words, opened, changed and removed", async ({
  page,
  context,
}) => {
  await open(page, "line");
  await end(page);
  await page.keyboard.press("Shift+Home");
  await page.keyboard.press("ControlOrMeta+k");
  await expect(field(page, "Address")).toBeFocused();
  for (const bad of ["javascript:alert(1)", "https://user:pass@example.com", "example.com"]) {
    await field(page, "Address").fill(bad);
    await page.keyboard.press("Enter");
    await expect(dock(page)).toContainText("That address cannot be linked.");
  }
  await axe(page, "link box with a problem");
  await field(page, "Address").fill("https://example.com/a");
  await page.keyboard.press("Enter");
  await expect(text(page).locator("a")).toHaveAttribute("href", "https://example.com/a");
  expect((await blocks(page))[0]).toMatchObject({
    content: [{ type: "link", href: "https://example.com/a" }],
  });

  await context.route("https://example.com/**", (route) => route.fulfill({ body: "there" }));
  await text(page).locator("a").click();
  expect(page.url()).toContain("/editor-sample");
  await axe(page, "link settings");
  const popup = page.waitForEvent("popup");
  await press(page, "Open link");
  expect((await popup).url()).toBe("https://example.com/a");
  await field(page, "Address").fill("/writing/other");
  await press(page, "Save link");
  expect((await blocks(page))[0]).toMatchObject({ content: [{ href: "/writing/other" }] });
  await text(page).locator("a").click();
  await press(page, "Remove link");
  expect((await blocks(page))[0]).toMatchObject({ content: [{ type: "text" }] });
});

test("a link with no words chosen writes its address, from the Add list", async ({ page }) => {
  await open(page, "line");
  await end(page);
  await page.keyboard.type(" ");
  await add(page, "Link");
  await field(page, "Address").fill("#a-heading");
  await page.keyboard.press("Enter");
  await expect(text(page).locator("a")).toHaveText("#a-heading");
  expect((await blocks(page))[0]).toMatchObject({ content: [{}, { href: "#a-heading" }] });
});

test("a side note: written, changed and removed", async ({ page }) => {
  await open(page, "line");
  await end(page);
  await page.keyboard.type(" /side");
  await page.keyboard.press("Enter");
  const note = page.getByRole("textbox", { name: "Side note text" });
  await expect(note).toBeFocused();
  await page.keyboard.type("In the margin");
  await page.keyboard.press("Shift+Home");
  await page.keyboard.press("ControlOrMeta+b");
  await page.keyboard.press("End");
  await axe(page, "writing a note");
  await press(page, "Done");
  await expect(text(page)).toBeFocused();
  await page.keyboard.type(" after");
  let made = await saved(page);
  const [[noteId, content] = []] = [...made.notes];
  expect(noteId).toMatch(/^n[0-9a-f]{12}$/);
  expect(content).toEqual([{ type: "text", text: "In the margin", marks: ["bold"] }]);
  expect(made.blocks[0]).toMatchObject({
    content: [{ text: "One line. " }, { type: "note", noteId }, { text: " after" }],
  });

  await text(page).locator("sup").click();
  await note.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" here");
  made = await saved(page);
  expect(made.notes.get(noteId as string)).toEqual([
    { type: "text", text: "In the margin here", marks: ["bold"] },
  ]);
  await text(page).locator("sup").click();
  await press(page, "Remove note");
  expect((await saved(page)).notes.size).toBe(0);
});

test("a note cited twice changes in both places", async ({ page }) => {
  await open(page, "twice");
  await text(page).locator("sup").first().click();
  const note = page.getByRole("textbox", { name: "Side note text" });
  await note.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("New words.");
  const { notes, json } = await saved(page);
  expect([...notes]).toEqual([["n-one", [{ type: "text", text: "New words." }]]]);
  const held = json.content[0]?.content?.filter((node) => node.type === "note") ?? [];
  expect(held.map((node) => node.attrs?.content)).toEqual([
    [{ type: "text", text: "New words." }],
    [{ type: "text", text: "New words." }],
  ]);
});

test("an empty list, quote or box can be written in or removed by keyboard", async ({ page }) => {
  await open(page, "bare");
  await expect(text(page).getByRole("button", { name: /^Remove/ })).toHaveCount(4);
  await axe(page, "empty blocks");
  const [list] = await blocks(page);
  expect(list?.type).toBe("paragraph");
  expect((await blocks(page)).map((block) => block.type)).toEqual([
    "paragraph",
    "list",
    "quote",
    "callout",
    "tasks",
  ]);
  await text(page).getByRole("button", { name: "Remove list" }).first().focus();
  await page.keyboard.press("Enter");
  await text(page).getByRole("button", { name: "Remove quote" }).focus();
  await page.keyboard.press("Space");
  await text(page).getByRole("button", { name: "Remove box" }).click();
  expect((await blocks(page)).map((block) => block.type)).toEqual(["paragraph", "tasks"]);
  await text(page).getByRole("button", { name: "Write here" }).click();
  await page.keyboard.type("a task");
  expect(await find(page, "tasks")).toMatchObject({ items: [{ content: [{ text: "a task" }] }] });
});

test("removing the only block leaves a line to type on", async ({ page }) => {
  await open(page, "line");
  await text(page).focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("again");
  expect(await blocks(page)).toMatchObject([{ content: [{ text: "again" }] }]);
});

test("ticking a task and leaving a video untitled", async ({ page }) => {
  await open(page, "full");
  await text(page).getByRole("checkbox").click();
  expect(await find(page, "tasks")).toMatchObject({ items: [{ checked: false }] });
  await axe(page, "every block");
  await text(page).getByText("A short film").click();
  await field(page, "Video title").fill("");
  await press(page, "Save video");
  await expect(dock(page)).toContainText("Give the video a title.");
  expect(await refused(page)).toEqual([]);
});
