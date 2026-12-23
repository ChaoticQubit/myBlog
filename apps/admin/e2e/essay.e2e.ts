import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { availableParallelism } from "node:os";
import AxeBuilder from "@axe-core/playwright";
import { connect } from "@myblog/db/client";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./csp-watch.ts";
import { SAMPLES } from "./editor-samples.ts";

const PREFIX = "e2e-essay";
const SEARCH_CATCH_UP = { timeout: 25_000 };

type Sql = ReturnType<typeof connect>["sql"];

async function owner<T>(run: (sql: Sql) => Promise<T>): Promise<T> {
  const connection = connect("owner_admin");
  try {
    return await run(connection.sql);
  } finally {
    await connection.close();
  }
}

type Row = {
  id: string;
  slug: string;
  previous: string[];
  title: string;
  summary: string;
  tags: string[];
  state: string;
  date: string | null;
  body: { blocks: unknown[] };
};

const rows = () =>
  owner(async (sql) => [
    ...(await sql<Row[]>`
      select id::text as id, slug, previous_slugs as previous, title, summary, tags, state,
        published_on::text as date, body
      from articles order by created_at`),
  ]);

async function row(id: string): Promise<Row> {
  const found = (await rows()).find((each) => each.id === id);
  if (!found) throw new Error("the essay is gone");
  return found;
}

/** Waits until the stored essay holds `words` somewhere in its text. */
const holds = (id: string, words: string) =>
  expect.poll(async () => JSON.stringify((await row(id)).body), SEARCH_CATCH_UP).toContain(words);

const paragraph = (id: string, text: string) => ({
  id,
  type: "paragraph",
  content: [{ type: "text", text }],
});

type Seed = {
  title?: string;
  summary?: string;
  state?: "draft" | "ready";
  date?: string | null;
  tags?: string[];
  slug?: string;
  blocks?: unknown[];
  notes?: ReadonlyMap<string, unknown>;
};

async function seed({
  title = `${PREFIX} seeded`,
  summary = "Words.",
  state = "draft",
  date = "2026-01-02",
  tags = [],
  slug = `${PREFIX}-${randomUUID().slice(0, 8)}`,
  blocks = [paragraph("b-one", "One line.")],
  notes = new Map(),
}: Seed = {}): Promise<string> {
  return owner(async (sql) => {
    const body = JSON.stringify({ version: 1, blocks });
    const [made] = await sql<{ id: string }[]>`
      insert into articles (slug, title, summary, state, published_on, tags, body)
      values (${slug}, ${title}, ${summary}, ${state}, ${date},
        array(select jsonb_array_elements_text(${JSON.stringify(tags)}::text::jsonb)),
        ${body}::text::jsonb)
      returning id::text as id`;
    if (!made) throw new Error("the essay was not stored");
    for (const [key, content] of notes) {
      await sql`insert into article_notes (article_id, key, kind, text)
        values (${made.id}, ${key}, 'text', ${JSON.stringify(content)}::text::jsonb)`;
    }
    return made.id;
  });
}

const clear = () => owner((sql) => sql`delete from articles`);

test.beforeAll(() =>
  owner(
    (sql) => sql`insert into profile (name, body)
      values ('Sample Person', '{"version": 1, "blocks": []}') on conflict (id) do nothing`,
  ),
);
test.beforeEach(clear);
test.afterAll(clear);

const title = (page: Page) => page.getByRole("textbox", { name: "Title", exact: true });
const text = (page: Page) => page.getByRole("textbox", { name: "Essay" });
const words = (page: Page) => page.locator(".adm-save-words");
const status = (page: Page) => page.getByRole("group", { name: "Status" });
const mode = (page: Page, name: "Write" | "Read") =>
  page.getByRole("group", { name: "Editor mode" }).getByRole("button", { name });
const saved = (page: Page) => expect(words(page)).toHaveText(/All edits saved|Everything is live/);

async function open(page: Page, id: string): Promise<void> {
  await page.goto(`/writing/${id}`);
  await expect(text(page)).toBeVisible();
}

async function typeAtEnd(page: Page, typed: string): Promise<void> {
  await text(page).locator("p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.type(typed);
}

async function makeLive(page: Page, named: string): Promise<void> {
  await page.locator('.adm-actions a[href="/live"]').click();
  const drawer: Locator = page.locator("dialog.adm-drawer[open]");
  await expect(drawer.locator(".adm-boxed")).toBeVisible();
  const first = await drawer.getByText("This is the first time").isVisible();
  for (const line of await drawer.locator(".adm-boxed").locator("li").all()) {
    const said = await line.innerText();
    if (said.includes(named) || (first && /Profile|Site settings/.test(said))) continue;
    await line.getByRole("checkbox").uncheck();
  }
  await drawer.getByRole("button", { name: "Make it live" }).click();
  await expect(drawer.getByText("live now.")).toBeVisible(SEARCH_CATCH_UP);
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
}

test("from an empty list to a live essay, a new address and back to an edit", async ({ page }) => {
  test.setTimeout(120_000);
  const named = `${PREFIX} path ${randomUUID().slice(0, 6)}`;
  const address = named.replaceAll(" ", "-");
  await page.goto("/writing");
  await expect(page.getByText("Nothing written yet.")).toBeVisible();
  await page.getByRole("button", { name: "New essay" }).click();
  await expect(title(page)).toBeFocused();
  const id = page.url().split("/writing/")[1]?.split("?")[0] as string;
  await page.keyboard.type(named);
  await page.keyboard.press("Enter");
  await expect(text(page)).toBeFocused();
  await page.keyboard.type("The first words.");
  await holds(id, "The first words.");
  await saved(page);
  expect((await row(id)).slug).toBe(address);
  await expect(page.getByText(`/writing/${address}`)).toBeVisible();
  await expect(page.getByText("Only you can see it.")).toBeVisible();
  await expect(page.getByText(/^\d+ words, about 1 min to read$/)).toBeVisible();

  await status(page).getByRole("button", { name: "Ready" }).click();
  await expect(page.getByText("Add a summary to make it ready.")).toBeVisible();
  await expect(page.getByText("Saved as a draft, because something is still")).toBeVisible();
  await expect(page.getByLabel("Date")).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
  expect(await row(id)).toMatchObject({ state: "draft", title: named });
  await page.getByLabel("Summary").fill("What it says.");
  await page.getByLabel("Tags").fill("one, two, one");
  await expect.poll(async () => (await row(id)).state).toBe("ready");
  await expect.poll(async () => (await row(id)).tags).toEqual(["one", "two"]);
  await expect(page.getByText("New, not live")).toBeVisible();
  await expect(page.getByText("Goes out next time you press Make it live.")).toBeVisible();

  await makeLive(page, named);
  await page.reload();
  await expect(page.getByText("Visitors can read this.")).toBeVisible();
  await expect(page.locator(".es-tags")).toHaveText("Live");

  await title(page).fill(`${named} renamed`);
  await typeAtEnd(page, " More.");
  await holds(id, "More.");
  expect((await row(id)).slug).toBe(address);
  await expect(page.locator(".es-tags")).toHaveText("Edited, not live");
  await page.getByRole("button", { name: "Change address" }).click();
  await page.getByLabel("Address").fill(`${address}-moved`);
  await page.getByLabel("Address").press("Enter");
  await expect(page.getByText("The old link keeps working")).toBeVisible();
  await expect.poll(async () => (await row(id)).slug).toBe(`${address}-moved`);
  expect((await row(id)).previous).toEqual([address]);

  await page.getByRole("link", { name: "Back to writing" }).click();
  await expect(page.getByRole("row", { name: new RegExp(`${named} renamed`) })).toContainText(
    "Edited, not live",
  );
});

test("words typed right after Enter in the title all land in the text", async ({ page }) => {
  await page.goto("/writing");
  await page.getByRole("button", { name: "New essay" }).click();
  await expect(title(page)).toBeFocused();
  await page.keyboard.type(`${PREFIX} quick`);
  await page.keyboard.press("Enter");
  await page.keyboard.type("Every letter counts.");
  await expect(text(page)).toHaveText("Every letter counts.");
  await expect(title(page)).toHaveValue(`${PREFIX} quick`);
});

test("a save changes no id of a block or note that did not change", async ({ page }) => {
  const sample = SAMPLES.full?.();
  if (!sample) throw new Error("no sample");
  const id = await seed({ blocks: [...sample.doc.blocks], notes: sample.notes });
  const ids = async () =>
    [...JSON.stringify((await row(id)).body).matchAll(/"(?:id|noteId)":"([^"]+)"/g)]
      .map((match) => match[1] as string)
      .sort();
  const before = await ids();
  await open(page, id);
  await text(page).getByText("The end.").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Again.");
  await holds(id, "Again.");
  expect(await ids()).toEqual(before);

  await page.keyboard.press("Enter");
  await page.keyboard.type("A new paragraph.");
  await text(page).getByText("First point").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Second point");
  await holds(id, "Second point");
  await holds(id, "A new paragraph.");
  const grown = await ids();
  expect(before.filter((each) => !grown.includes(each))).toEqual([]);
  expect(grown.length).toBe(before.length + 1);

  await page.keyboard.type(", longer");
  await holds(id, "Second point, longer");
  await saved(page);
  expect(await ids()).toEqual(grown);
});

test("two tabs on one essay are told apart and nothing typed is lost", async ({
  page,
  problems,
}) => {
  const id = await seed();
  const other = await page.context().newPage();
  await open(page, id);
  await open(other, id);
  await typeAtEnd(page, " From the first.");
  await holds(id, "From the first.");
  await typeAtEnd(other, " From the second.");
  await expect(other.getByText("This was changed somewhere else")).toBeVisible();
  await expect(words(other)).toHaveText("Not saved. Changed elsewhere.");
  await expect(text(other)).toContainText("From the second.");
  await mode(other, "Read").click();
  await expect(other.getByText("not saved yet, so they are not shown")).toBeVisible();
  await expect(other.getByRole("region", { name: "Read" })).not.toContainText("From the second.");
  await mode(other, "Write").click();
  await other.getByRole("button", { name: "Overwrite with mine" }).click();
  await holds(id, "From the second.");
  await saved(other);
  await other.close();
  problems.length = 0;
});

test("leaving with unsaved words asks first, by link and by closing", async ({ page }) => {
  const id = await seed();
  await open(page, id);
  const asked: string[] = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.type());
    void dialog.dismiss();
  });
  await typeAtEnd(page, " Unsaved.");
  await page.getByRole("link", { name: "Back to writing" }).click();
  await expect.poll(() => asked).toEqual(["confirm"]);
  expect(page.url()).toContain(id);
  await holds(id, "Unsaved.");
  await saved(page);

  await typeAtEnd(page, " Closing.");
  await page.close({ runBeforeUnload: true });
  await expect.poll(() => asked).toEqual(["confirm", "beforeunload"]);
  expect(page.isClosed()).toBe(false);
  await holds(id, "Closing.");
});

test("the back button inside the dashboard keeps the words on their way", async ({ page }) => {
  await page.goto("/writing");
  await page.getByRole("button", { name: "New essay" }).click();
  await expect(title(page)).toBeFocused();
  await page.keyboard.type(`${PREFIX} back`);
  await page.keyboard.press("Enter");
  await expect(text(page)).toBeFocused();
  await page.keyboard.type("Gone back.");
  const id = page.url().split("/writing/")[1]?.split("?")[0] as string;
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Writing", level: 1 })).toBeVisible();
  await holds(id, "Gone back.");
});

test("the back button out of a loaded essay asks first", async ({ page }) => {
  const id = await seed();
  await page.goto("/writing");
  await page.getByRole("link", { name: `${PREFIX} seeded` }).click();
  await typeAtEnd(page, " Stay.");
  const asked: string[] = [];
  page.once("dialog", (dialog) => {
    asked.push(dialog.type());
    void dialog.dismiss();
  });
  await page.evaluate(() => history.back());
  await expect.poll(() => asked).toEqual(["beforeunload"]);
  expect(page.url()).toContain(id);
  await holds(id, "Stay.");
});

test("a lost connection is said, and the words go when it is back", async ({ page, problems }) => {
  const id = await seed();
  await open(page, id);
  await page.route("**/writing/save", (route) => route.abort());
  await typeAtEnd(page, " Held back.");
  await expect(words(page)).toContainText("Connection lost");
  expect(JSON.stringify((await row(id)).body)).not.toContain("Held back.");
  await page.unroute("**/writing/save");
  await holds(id, "Held back.");
  await saved(page);
  problems.length = 0;
});

test("a reload in the middle of typing asks, and keeps what was saved", async ({ page }) => {
  const id = await seed();
  await open(page, id);
  await typeAtEnd(page, " Kept.");
  await holds(id, "Kept.");
  await saved(page);
  await page.keyboard.type(" Half a");
  page.once("dialog", (dialog) => void dialog.accept());
  await page.reload();
  await expect(text(page)).toContainText("Kept.");
});

test("every refusal is said at its place and the words are kept", async ({ page, problems }) => {
  await seed({ slug: `${PREFIX}-taken`, title: `${PREFIX} holder` });
  const id = await seed({ title: "", summary: "", date: null });
  await open(page, id);
  await status(page).getByRole("button", { name: "Ready" }).click();
  await expect(page.getByText("Add a title to make it ready.")).toBeVisible();
  await expect(page.getByText("Add a summary to make it ready.")).toBeVisible();
  await typeAtEnd(page, " Typed anyway.");
  await holds(id, "Typed anyway.");

  await page.getByRole("button", { name: "Change address" }).click();
  await page.getByLabel("Address").fill(`${PREFIX}-taken`);
  await page.getByLabel("Address").press("Enter");
  await expect(page.getByText("already uses this address")).toBeVisible();
  await expect(words(page)).toHaveText("Not saved. Fix the marked fields.");

  await page.getByLabel("Summary").fill("x".repeat(501));
  await expect(page.getByText("The earlier one is kept.").first()).toBeVisible();
  await typeAtEnd(page, " And still.");
  await holds(id, "And still.");
  expect((await row(id)).summary).toBe("");
  await expect(page.getByLabel("Summary")).toHaveValue("x".repeat(501));
  problems.length = 0;
});

test("a picture that is not in the library is refused in words", async ({ page, problems }) => {
  const image = {
    id: "b-image",
    type: "image",
    assetId: randomUUID(),
    alt: "Lost",
    size: "text",
  };
  const id = await seed({ blocks: [paragraph("b-one", "One line."), image] });
  await open(page, id);
  await text(page).getByText("One line.").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Changed.");
  await expect(page.getByText("A picture in the text is not in your library.")).toBeVisible();
  await expect(text(page)).toContainText("Changed.");
  problems.length = 0;
});

test("Read shows the saved copy as the site draws it, and runs nothing", async ({ page }) => {
  const notes = new Map([["n-one", [{ type: "text", text: "A side note." }]]]);
  const cited = {
    id: "b-cited",
    type: "paragraph",
    content: [
      { type: "text", text: "<img src=x onerror=window.hacked=1>" },
      { type: "note", noteId: "n-one" },
    ],
  };
  const id = await seed({ title: `${PREFIX} read`, blocks: [cited], notes });
  await open(page, id);
  await mode(page, "Read").click();
  const read = page.getByRole("region", { name: "Read" });
  await expect(read.getByRole("heading", { level: 1 })).toHaveText(`${PREFIX} read`);
  await expect(read).toContainText("<img src=x onerror=window.hacked=1>");
  await expect(read).toContainText("A side note.");
  await expect(read.locator("img, script")).toHaveCount(0);
  expect(await page.evaluate(() => "hacked" in window)).toBe(false);
  await mode(page, "Write").click();
  await typeAtEnd(page, " Fresh words.");
  await mode(page, "Read").click();
  await expect(read).toContainText("Fresh words.");
  await page.reload();
  await expect(page.getByRole("region", { name: "Read" })).toContainText("Fresh words.");
});

test("removing asks once and says what visitors see", async ({ page }) => {
  await seed();
  await page.goto("/writing");
  await page.getByRole("link", { name: `${PREFIX} seeded` }).click();
  await page.getByRole("button", { name: "Remove this essay" }).click();
  await expect(page.getByText("Visitors never saw it.")).toBeVisible();
  await page.getByRole("button", { name: "Keep it" }).click();
  await page.getByRole("button", { name: "Remove this essay" }).click();
  await page.getByRole("button", { name: "Remove it" }).click();
  await expect(page.getByText("Nothing written yet.")).toBeVisible();
  expect(await rows()).toEqual([]);
});

test("the whole of it can be done with the keyboard", async ({ page, browserName }) => {
  const tab = browserName === "webkit" ? "Alt+Tab" : "Tab";
  const reach = async (name: string) => {
    for (let at = 0; at < 60; at += 1) {
      const found = await page.evaluate(() => {
        const on = document.activeElement as HTMLInputElement | null;
        return (on?.labels?.[0]?.textContent || on?.textContent || "").trim();
      });
      if (found === name) return;
      await page.keyboard.press(tab);
    }
    throw new Error(`the keyboard never reached ${name}`);
  };
  await page.goto("/writing");
  await reach("New essay");
  await page.keyboard.press("Enter");
  await expect(title(page)).toBeFocused();
  await page.keyboard.type(`${PREFIX} keys`);
  await page.keyboard.press("Enter");
  await expect(text(page)).toBeFocused();
  await page.keyboard.type("Typed with keys.");
  const [made] = await rows();
  const id = made?.id as string;
  await holds(id, "Typed with keys.");
  await reach("Ready");
  await page.keyboard.press("Space");
  await reach("Summary");
  await page.keyboard.type("Said.");
  await expect.poll(async () => (await row(id)).state).toBe("ready");
  await reach("Remove this essay");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Keep it" })).toBeFocused();
  await saved(page);
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("button", { name: "Remove it" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Nothing written yet.")).toBeVisible();
});

async function fits(page: Page, state: string): Promise<void> {
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  const wide = await page.evaluate(() =>
    [...document.querySelectorAll("main *")]
      .filter((el) => el.getBoundingClientRect().right > document.documentElement.clientWidth + 1)
      .map((el) => `${el.tagName}.${el.className}`)
      .slice(0, 6),
  );
  expect(over, `${state} scrolls sideways: ${wide}`).toBeLessThanOrEqual(0);
  await page.waitForFunction(() => document.getAnimations().length === 0);
  const found = await new AxeBuilder({ page }).analyze();
  expect(found.violations.map((each) => `${state}: ${each.id} ${each.nodes[0]?.target}`)).toEqual(
    [],
  );
}

for (const scheme of ["dark", "light"] as const) {
  test(`Write and Read fit and pass axe at every width, ${scheme}`, async ({ page }) => {
    test.setTimeout(90_000);
    const sample = SAMPLES.full?.();
    if (!sample) throw new Error("no sample");
    const id = await seed({
      title: "Averylongunbrokentitlewordthatmustwraponaphonescreen and more",
      blocks: [...sample.doc.blocks],
      notes: sample.notes,
      tags: ["a-rather-long-tag-without-any-space"],
    });
    await page.emulateMedia({ colorScheme: scheme });
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/writing");
      await fits(page, `list ${width}`);
      await open(page, id);
      await fits(page, `write ${width}`);
      await page.getByRole("button", { name: "Remove this essay" }).click();
      await page.getByRole("button", { name: "Change address" }).click();
      await fits(page, `write open ${width}`);
      await mode(page, "Read").click();
      await expect(
        page.getByRole("region", { name: "Read" }).getByRole("heading").first(),
      ).toBeVisible();
      await fits(page, `read ${width}`);
    }
  });
}

/** 200,000 characters in runs that change style every few, close to what the table can store. */
function largest(): unknown[] {
  const run = (at: number) => ({
    type: "text",
    text: "slow. ",
    ...(at % 2 === 0 ? {} : { marks: ["bold"] }),
  });
  return Array.from({ length: 1000 }, (_, block) => ({
    id: `b${block}`,
    type: "paragraph",
    content: Array.from({ length: 33 }, (_, at) => run(at)),
  }));
}

test("the largest essay opens, takes typing and saves", async ({ page, browserName }) => {
  test.setTimeout(400_000);
  const blocks = largest();
  const measure = async (load: string) => {
    const id = await seed({ blocks });
    const size = JSON.stringify((await row(id)).body).length;
    let start = Date.now();
    await open(page, id);
    await expect(text(page).locator("p").nth(999)).toBeAttached();
    const opened = Date.now() - start;
    await text(page).locator("p").nth(2).click();
    await page.keyboard.press("End");
    start = Date.now();
    await page.keyboard.type("Quick brown fox.");
    const typed = Date.now() - start;
    start = Date.now();
    await holds(id, "Quick brown fox.");
    const stored = Date.now() - start;
    console.log(
      `TIMING ${browserName} ${load} ${size} bytes: open ${opened} ms, 16 keys ${typed} ms, stored ${stored} ms after`,
    );
    await saved(page);
  };
  await measure("quiet");
  const busy = Array.from({ length: availableParallelism() }, () =>
    spawn("sh", ["-c", "while :; do :; done"], { stdio: "ignore" }),
  );
  try {
    await measure("busy");
  } finally {
    for (const child of busy) child.kill("SIGKILL");
  }
});
