import { expect, type Page, test } from "@playwright/test";
import {
  axe,
  clearPictures,
  dock,
  end,
  open,
  paste,
  picture,
  refused,
  saved,
  sql,
  text,
  underPolicy,
} from "./editor-rig.ts";

underPolicy();

const PREFIX = "e2e-editor-paste";
test.beforeEach(() => clearPictures(PREFIX));
test.afterAll(() => clearPictures(PREFIX));

const blocks = async (page: Page) => (await saved(page)).blocks;
const LEFT_OUT =
  "A picture in what you pasted was left out; to add it, copy the picture itself and paste it.";
const DOT = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAAElFTkSuQmCC";

async function fromElsewhere(page: Page, data: Record<string, string>) {
  await open(page, "empty");
  await text(page).click();
  await paste(page, data);
}

test("a web page keeps its shape, bold and italic; its pictures and bad links stay behind", async ({
  page,
}) => {
  const html = `<style>.x{color:red}</style><h1 style="color:red">Title of a page</h1>
    <p class="x" style="margin:4px">Some <span style="font-weight:700">heavy</span> and
    <span style="font-style:italic">slanted</span> words,
    <a href="https://example.com/good">a link</a>, <a href="javascript:alert(1)">a script</a>,
    <a href="https://user:pass@example.com/">a password</a>.</p>
    <p><img src="https://example.com/tracker.png"><img src="${DOT}"></p>
    <ul><li>one</li><li>two</li></ul>
    <aside data-tone="loud">shout</aside><figure data-asset-id="abc" data-size="huge"></figure>`;
  await fromElsewhere(page, { "text/html": html, "text/plain": "Title of a page" });
  await expect(page.getByRole("status").filter({ hasText: LEFT_OUT })).toBeVisible();
  await axe(page, "a picture left out");
  const made = await blocks(page);
  expect(made.map((block) => block.type)).toContain("list");
  expect(made[0]).toMatchObject({ type: "heading", level: 2 });
  const json = JSON.stringify(made);
  expect(json).toContain('{"type":"text","text":"heavy","marks":["bold"]}');
  expect(json).toContain('{"type":"text","text":"slanted","marks":["italic"]}');
  expect(json).toContain('"href":"https://example.com/good"');
  for (const gone of ["javascript", "user:pass", "tracker.png", "data:image"]) {
    expect(json).not.toContain(gone);
  }
  await page.getByRole("button", { name: "OK" }).click();
  await expect(page.getByText(LEFT_OUT)).toBeHidden();
});

test("words from a word processor arrive as paragraphs with their marks", async ({ page }) => {
  const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta charset="utf-8">
    <style>p.MsoNormal{margin:0;font-family:"Calibri"}</style></head><body>
    <p class="MsoNormal" style="mso-margin-top-alt:auto"><b style="mso-bidi-font-weight:normal">
    <span style="font-size:14.0pt">Bold start</span></b> and
    <i style="mso-bidi-font-style:normal">italic end</i><o:p></o:p></p>
    <p class="MsoNormal"><span style="mso-spacerun:yes">  </span>Second line.<o:p>&nbsp;</o:p></p>
    <table border="1"><tr><td><p>cell a</p></td><td><p>cell b</p></td></tr>
    <tr><td><p>cell c</p></td><td><p>cell d</p></td></tr></table></body></html>`;
  await fromElsewhere(page, { "text/html": html, "text/plain": "Bold start and italic end" });
  const made = await blocks(page);
  const json = JSON.stringify(made);
  expect(json).toContain('"text":"Bold start","marks":["bold"]');
  expect(json).toContain('"text":"italic end","marks":["italic"]');
  expect(json).toContain("Second line.");
  expect(made.map((block) => block.type)).toContain("table");
});

test("a plain text file arrives as its lines, and can be undone and redone", async ({ page }) => {
  await fromElsewhere(page, { "text/plain": "First line.\nSecond line.\n\n<b>not bold</b>" });
  const json = JSON.stringify(await blocks(page));
  expect(json).toContain("Second line.");
  expect(json).toContain("<b>not bold</b>");
  await text(page).focus();
  await page.keyboard.press("ControlOrMeta+z");
  expect(await blocks(page)).toMatchObject([{ content: [] }]);
  await text(page).focus();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  expect(JSON.stringify(await blocks(page))).toContain("Second line.");
});

test("too much pasted text is refused with the server's sentence", async ({ page }) => {
  test.setTimeout(90_000);
  await fromElsewhere(page, { "text/plain": "word ".repeat(40_100) });
  expect(await refused(page)).toEqual(["passes 200000 characters of text in total"]);
});

type Sent = { name: string; type: string; bytes: number[] };

const sent = (file: { name: string; mimeType: string; buffer: Buffer }): Sent => ({
  name: file.name,
  type: file.mimeType,
  bytes: [...file.buffer],
});

/** A paste or drop carrying files, which no key press can put on the clipboard. */
async function hand(page: Page, kind: "paste" | "drop", file: Sent, words = "") {
  await text(page).evaluate(
    (element, { kind, file, words }) => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(file.bytes)], file.name, { type: file.type }));
      if (words) data.items.add(words, "text/plain");
      const { left, top } = element.getBoundingClientRect();
      const at = { bubbles: true, cancelable: true, clientX: left + 5, clientY: top + 5 };
      const event =
        kind === "paste"
          ? new ClipboardEvent("paste", { ...at, clipboardData: data })
          : new DragEvent("drop", { ...at, dataTransfer: data });
      element.dispatchEvent(event);
    },
    { kind, file, words },
  );
}

const images = async (page: Page) => (await blocks(page)).filter((each) => each.type === "image");

test("a pasted picture is stored first and then lands where it was pasted", async ({ page }) => {
  await open(page, "line");
  await end(page);
  await page.keyboard.press("Enter");
  await hand(page, "paste", sent(await picture(`${PREFIX} pasted`, "#613")));
  await expect(text(page).locator(".ed-picture img")).toBeVisible();
  await page.keyboard.type("below");
  const made = await blocks(page);
  expect(made.map((block) => block.type)).toEqual(["paragraph", "image", "paragraph"]);
  expect(made[1]).toMatchObject({ alt: "", size: "text" });
  await text(page).locator(".ed-picture").click();
  await expect(dock(page).getByRole("textbox", { name: "Description" })).toHaveValue("");
  await text(page).focus();
});

test("a dropped picture is added, and a dropped document is turned away", async ({ page }) => {
  await open(page, "line");
  await hand(page, "drop", sent(await picture(`${PREFIX} dropped`, "#163")));
  await expect(text(page).locator(".ed-picture img")).toBeVisible();
  expect(await images(page)).toHaveLength(1);
  await hand(page, "drop", { name: "a.pdf", type: "application/pdf", bytes: [37, 80] });
  await expect(page.getByText("Only pictures can be added that way.")).toBeVisible();
  expect(page.url()).toContain("/editor-sample");
});

test("words that come with a picture of themselves are pasted as words", async ({ page }) => {
  await open(page, "empty");
  await text(page).click();
  await hand(page, "paste", sent(await picture(`${PREFIX} word`, "#111")), "Only the words.");
  await expect(text(page)).toContainText("Only the words.");
  expect(await images(page)).toEqual([]);
});

test("a picture that cannot be stored leaves nothing in the text", async ({ page }) => {
  await open(page, "line");
  await hand(page, "drop", { name: `${PREFIX} broken.png`, type: "image/png", bytes: [1, 2, 3] });
  await expect(page.locator(".adm-images-problem")).toHaveText(/\w.*\./);
  await axe(page, "a picture refused");
  await expect(text(page).locator(".ed-adding")).toHaveCount(0);
  expect(await images(page)).toEqual([]);
  await page.getByRole("button", { name: "Clear list" }).click();

  await page.route("**/pictures/upload", (route) => route.abort());
  await hand(page, "drop", sent(await picture(`${PREFIX} lost`, "#999")));
  await expect(page.locator(".adm-images-problem")).toBeVisible();
  await expect(text(page).locator(".ed-adding")).toHaveCount(0);
  expect(await images(page)).toEqual([]);
});

test("while a picture is on its way the document holds nothing of it", async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((done) => {
    release = done;
  });
  await page.route("**/pictures/upload", async (route) => {
    await held;
    await route.abort().catch(() => {});
  });
  await open(page, "line");
  await hand(page, "drop", sent(await picture(`${PREFIX} slow`, "#999")));
  await expect(text(page).locator(".ed-adding")).toHaveText("Adding picture");
  await axe(page, "a picture on its way");
  expect((await blocks(page)).map((block) => block.type)).toEqual(["paragraph"]);
  await page.getByRole("button", { name: /^Cancel / }).click();
  await expect(text(page).locator(".ed-adding")).toHaveCount(0);
  expect(await images(page)).toEqual([]);

  await hand(page, "drop", sent(await picture(`${PREFIX} left`, "#999")));
  await expect(text(page).locator(".ed-adding")).toHaveCount(1);
  let warned = "";
  page.once("dialog", (dialog) => {
    warned = dialog.message();
    void dialog.accept();
  });
  await page.getByRole("link", { name: "Overview" }).click();
  await expect(page).not.toHaveURL(/editor-sample/);
  expect(warned).not.toBe("");
  const kept = await sql((q) => q`select 1 from media_assets where name like ${`${PREFIX}%`}`);
  expect(kept).toHaveLength(0);
  release();
});

test("copying a picture inside the essay keeps it", async ({ page }) => {
  await open(page, "line");
  await hand(page, "drop", sent(await picture(`${PREFIX} twice`, "#555")));
  await expect(text(page).locator(".ed-picture img")).toBeVisible();
  await text(page).focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("ControlOrMeta+c");
  await end(page);
  await page.keyboard.press("ControlOrMeta+v");
  expect(await images(page)).toHaveLength(2);
  await expect(page.getByText(LEFT_OUT)).toBeHidden();
});
