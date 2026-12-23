import { expect, type Page, test } from "@playwright/test";
import { axe, end, freshLine, menu, open, saved, text, tool, underPolicy } from "./editor-rig.ts";

underPolicy();

const kinds = async (page: Page) => (await saved(page)).blocks.map((block) => block.type);
const last = async (page: Page) => (await saved(page)).blocks.at(-1);

async function choose(page: Page, typed: string) {
  await page.keyboard.type(`/${typed}`);
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(menu(page)).toBeHidden();
}

test("the toolbar is one stop, moved with arrows, and shows what is on", async ({ page }) => {
  await open(page, "empty");
  await text(page).click();
  await page.keyboard.type("word");
  await page.keyboard.press("Shift+Home");
  await page.keyboard.press("Alt+F10");
  await expect(tool(page, "Bold")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(tool(page, "Bold")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Alt+F10");
  await page.keyboard.press("ArrowRight");
  await expect(tool(page, "Italic")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(tool(page, "Italic")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Alt+F10");
  await page.keyboard.press("End");
  await expect(tool(page, "Add")).toBeFocused();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowLeft");
  await expect(tool(page, "Add")).toBeFocused();
  await expect(page.getByRole("toolbar").locator('[tabindex="0"]')).toHaveCount(1);
  expect((await saved(page)).blocks[0]).toMatchObject({
    content: [{ text: "word", marks: ["bold", "italic"] }],
  });
});

test("Code marks words, Heading and Quote change the block and change it back", async ({
  page,
}) => {
  await open(page, "empty");
  await text(page).click();
  await page.keyboard.type("word");
  await page.keyboard.press("Shift+Home");
  await tool(page, "Code").click();
  expect((await saved(page)).blocks[0]).toMatchObject({ content: [{ marks: ["code"] }] });
  await text(page).focus();
  await tool(page, "Heading").click();
  expect((await saved(page)).blocks[0]).toMatchObject({ type: "heading", level: 2 });
  await text(page).focus();
  await tool(page, "Heading").click();
  await tool(page, "Quote").click();
  await expect(tool(page, "Quote")).toHaveAttribute("aria-pressed", "true");
  expect(await kinds(page)).toEqual(["quote"]);
  await text(page).focus();
  await tool(page, "Quote").click();
  expect(await kinds(page)).toEqual(["paragraph"]);
});

test("Tab goes from the title through the tools into the text", async ({ page, browserName }) => {
  test.skip(browserName === "webkit", "Safari leaves buttons out of Tab unless asked");
  await open(page);
  await page.getByRole("textbox", { name: "Title", exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(tool(page, "Bold")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(text(page)).toBeFocused();
  await saved(page);
});

test("Enter in the title moves into the text", async ({ page }) => {
  await open(page);
  await page.getByRole("textbox", { name: "Title", exact: true }).focus();
  await page.keyboard.press("End");
  await page.keyboard.type(" again");
  await page.keyboard.press("Enter");
  await expect(text(page)).toBeFocused();
  await page.keyboard.type("First. ");
  await saved(page);
  expect(await page.evaluate(() => window.essay?.title)).toBe("A test essay again");
});

test("the slash menu filters, moves with arrows and is read by a screen reader", async ({
  page,
}) => {
  await open(page);
  await freshLine(page);
  await page.keyboard.press("Enter");
  await page.keyboard.type("/");
  await expect(menu(page).getByRole("option")).toHaveCount(17);
  await expect(text(page)).toBeFocused();
  await expect(text(page)).toHaveAttribute("aria-controls", "ed-menu");
  await expect(text(page)).toHaveAttribute("aria-activedescendant", "ed-menu-heading2");
  await expect(page.locator(".ed-menu")).toBeInViewport({ ratio: 1 });
  await axe(page, "slash menu");
  await page.keyboard.press("ArrowUp");
  await expect(text(page)).toHaveAttribute("aria-activedescendant", "ed-menu-sideNote");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(menu(page).getByRole("option", { selected: true })).toHaveText("Smaller heading");
  await page.keyboard.type("box");
  await expect(menu(page).getByRole("option")).toHaveText(["Note box", "Tip box", "Warning box"]);
  await page.keyboard.type("zz");
  await expect(page.getByText("Nothing matches. Press Escape to close.")).toBeVisible();
  await axe(page, "slash menu without a match");
  await page.keyboard.press("Escape");
  await expect(menu(page)).toBeHidden();
  await expect(text(page)).not.toHaveAttribute("aria-activedescendant", /./);
  await page.keyboard.type(" kept");
  await expect(text(page)).toContainText("/boxzz kept");
  expect(JSON.stringify((await saved(page)).blocks)).toContain("/boxzz kept");
});

test("a slash inside a word, or one already in the text, opens nothing", async ({ page }) => {
  await open(page, "empty");
  await text(page).click();
  await page.keyboard.type("and/or");
  await expect(menu(page)).toBeHidden();
  await page.keyboard.type(" /x");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowRight");
  await expect(menu(page)).toBeHidden();
  expect(JSON.stringify((await saved(page)).blocks)).toContain("and/or /x");
});

const MADE: [string, Record<string, unknown>][] = [
  ["heading", { type: "heading", level: 2 }],
  ["smaller", { type: "heading", level: 3 }],
  ["smallest", { type: "heading", level: 4 }],
  ["bulleted", { type: "list", style: "bullet" }],
  ["numbered", { type: "list", style: "number" }],
  ["task", { type: "tasks" }],
  ["quote", { type: "quote" }],
  ["note box", { type: "callout", tone: "note" }],
  ["tip", { type: "callout", tone: "tip" }],
  ["warning", { type: "callout", tone: "warning" }],
  ["code", { type: "code" }],
];

for (const [typed, block] of MADE) {
  test(`the slash menu makes a ${typed} block that can be typed into`, async ({ page }) => {
    await open(page);
    await freshLine(page);
    await page.keyboard.press("Enter");
    await choose(page, typed);
    await page.keyboard.type("inside");
    const made = await last(page);
    expect(made).toMatchObject(block);
    expect(JSON.stringify(made)).toContain("inside");
  });
}

test("the slash menu adds a table and a divider and leaves a line to go on", async ({ page }) => {
  await open(page, "empty");
  await text(page).click();
  await choose(page, "table");
  await page.keyboard.type("first");
  await page.keyboard.press("Tab");
  await page.keyboard.type("second");
  let made = (await saved(page)).blocks[0];
  expect(made).toMatchObject({
    type: "table",
    header: [[{ text: "first" }], [{ text: "second" }], []],
  });
  await open(page, "empty");
  await text(page).click();
  await choose(page, "divider");
  await page.keyboard.type("after");
  expect(await kinds(page)).toEqual(["divider", "paragraph"]);
  made = (await saved(page)).blocks[1];
  expect(made).toMatchObject({ content: [{ text: "after" }] });
});

test("the Add button reaches the same list without knowing the slash", async ({ page }) => {
  await open(page);
  await tool(page, "Add").click();
  await expect(menu(page)).toBeFocused();
  await expect(tool(page, "Add")).toHaveAttribute("aria-expanded", "true");
  await axe(page, "add menu");
  await page.keyboard.type("warnin");
  await expect(menu(page).getByRole("option")).toHaveText(["Warning box"]);
  await page.keyboard.press("Enter");
  await page.keyboard.type("careful");
  const made = await last(page);
  expect(made).toMatchObject({ type: "callout", tone: "warning" });
  expect(JSON.stringify(made)).toContain("careful");

  await text(page).focus();
  await tool(page, "Add").click();
  await page.keyboard.press("Escape");
  await expect(menu(page)).toBeHidden();
  await expect(text(page)).toBeFocused();
  await tool(page, "Add").click();
  await menu(page).getByRole("option", { name: "Divider" }).click();
  expect(JSON.stringify((await saved(page)).blocks)).toContain('"type":"divider"');
});

test("Markdown habits work while typing", async ({ page }) => {
  await open(page, "empty");
  await text(page).click();
  await page.keyboard.type("## Head");
  await page.keyboard.press("Enter");
  await page.keyboard.type("- point");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("1. step");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("> said");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("```");
  await page.keyboard.press("Enter");
  await page.keyboard.type("x = 1");
  expect(await kinds(page)).toEqual(["heading", "list", "list", "quote", "code"]);
});

test("undo and redo, and giving a new block its id is not a step of its own", async ({ page }) => {
  await open(page, "line");
  const before = (await saved(page)).blocks;
  await freshLine(page);
  await page.waitForTimeout(600);
  await page.keyboard.type("more");
  const made = (await saved(page)).blocks.at(-1);
  expect(made?.id).toMatch(/^b[0-9a-f]{12}$/);
  expect((await saved(page)).blocks.at(-1)?.id).toBe(made?.id);
  await text(page).focus();
  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.press("ControlOrMeta+z");
  expect((await saved(page)).blocks).toEqual(before);
  await text(page).focus();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  expect(JSON.stringify((await saved(page)).blocks)).toContain("more");
});

test("a copied block gets an id of its own and keeps the first one's", async ({ page }) => {
  await open(page);
  await text(page).focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("ControlOrMeta+c");
  await end(page);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.press("ControlOrMeta+v");
  const ids = (await saved(page)).json.content.flatMap((node) => [node.attrs?.id]);
  expect(ids.slice(0, 2)).toEqual(["b-one", "b-two"]);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids.length).toBeGreaterThan(3);
});

test("a note pasted a second time is a note of its own", async ({ page }) => {
  await open(page, "full");
  await text(page).focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("ControlOrMeta+c");
  await end(page);
  await page.keyboard.press("Enter");
  await page.keyboard.press("ControlOrMeta+v");
  const { notes } = await saved(page);
  expect(notes.size).toBe(2);
  expect([...notes.keys()].every((id) => id === "n-one" || /^n[0-9a-f]{12}$/.test(id))).toBe(true);
});

test("an empty title line and empty code block stay usable", async ({ page }) => {
  await open(page, "empty");
  await expect(text(page).locator("[data-placeholder]")).toHaveCount(1);
  await text(page).click();
  await choose(page, "code");
  expect((await saved(page)).blocks).toMatchObject([{ type: "code", code: "" }]);
});
