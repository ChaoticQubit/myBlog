import AxeBuilder from "@axe-core/playwright";
import { type Connection, connect } from "@myblog/db/client";
import { diff } from "@myblog/site/diff";
import { readLive } from "@myblog/site/live";
import { release } from "@myblog/site/release";
import { readWorking } from "@myblog/site/working";
import { unlabelledControls } from "@myblog/ui/lib/label-check";
import { expect, type Page, test } from "@playwright/test";

const PREFIX = "e2e-shelf";
const NOW = `${PREFIX} Now`;
const ALPHA = `${PREFIX} Alpha`;
const BETA = `${PREFIX} Beta`;
const GAMMA = `${PREFIX} Gamma`;
const FRESH = `${PREFIX} Fresh`;
const SAVE = "**/shelf/save";
const ORIGIN = { Origin: "http://admin.localhost:4100" };

async function asOwner<T>(use: (owner: Connection) => Promise<T>): Promise<T> {
  const owner = connect("owner_admin");
  try {
    return await use(owner);
  } finally {
    await owner.close();
  }
}

async function publishOwn(owner: Connection): Promise<void> {
  const { snapshots, problems } = await readWorking(owner);
  const changes = diff(snapshots, await readLive(owner), problems).filter(
    (change) => change.kind === "shelf" && change.title.startsWith(PREFIX),
  );
  if (changes.length === 0) return;
  expect(await release(owner, changes, null)).toMatchObject({ ok: true });
}

const clear = () =>
  asOwner(async (owner) => {
    await owner.sql`delete from media_entries where title like ${`${PREFIX}%`}`;
    await publishOwn(owner);
  });

const seed = () =>
  asOwner(async (owner) => {
    const rows = [
      [NOW, "book", 9000, null],
      [ALPHA, "film", 9001, "2026-02-01"],
      [BETA, "book", 9002, "2026-02-01"],
      [GAMMA, "game", 9003, "2026-02-01"],
      [FRESH, "film", 9004, "2026-02-01"],
    ] as const;
    for (const [title, kind, position, finished] of rows) {
      if (title === FRESH) await publishOwn(owner);
      await owner.sql`insert into media_entries
        (kind, title, creator, position, started_on, finished_on, private)
        values (${kind}, ${title}, 'Sample Author', ${position}, '2026-01-01', ${finished}, false)`;
    }
  });

type Row = { title: string; note: string | null; private: boolean; position: number };

const stored = (title: string) =>
  asOwner(async (owner) => {
    const rows = await owner.sql<Row[]>`
      select title, note, private, position from media_entries where title = ${title}`;
    return rows[0];
  });

const total = () =>
  asOwner(async (owner) => {
    const [row] = await owner.sql<{ n: number }[]>`select count(*)::int as n from media_entries`;
    return row?.n ?? 0;
  });

const counted = (count: number) => `${count} books, films and games`;
const drawer = (page: Page) => page.getByRole("dialog");
const CARDS = ".adm-shelf-now button, .adm-shelf-grid button";
const card = (page: Page, title: string) => page.locator(CARDS).filter({ hasText: title });
const field = (page: Page, label: string) => drawer(page).getByLabel(label, { exact: true });
const toggle = (page: Page) => drawer(page).getByRole("switch", { name: "Show to visitors" });
const status = (page: Page) => drawer(page).getByRole("status");
const words = (page: Page) => page.locator(".adm-save-words");
const saved = (page: Page) =>
  expect(status(page)).toHaveText("All edits saved", { timeout: 10_000 });
const done = (page: Page) => drawer(page).getByRole("button", { name: "Done" });
const order = async (page: Page) =>
  (await page.locator(".adm-shelf-grid button .adm-cover > span").allTextContents()).filter(
    (text) => text.startsWith(PREFIX),
  );

async function open(page: Page, title: string) {
  await card(page, title).click();
  await expect(drawer(page).getByRole("heading", { level: 1 })).toHaveText(title);
}

async function add(page: Page) {
  await page.getByRole("button", { name: "Add to shelf" }).click();
  await expect(drawer(page)).toBeVisible();
}

async function axe(page: Page, state: string) {
  const found = await new AxeBuilder({ page }).analyze();
  expect(found.violations.map((each) => `${state}: ${each.id} ${each.nodes[0]?.target}`)).toEqual(
    [],
  );
}

test.beforeEach(async ({ page }) => {
  await clear();
  await seed();
  await page.goto("/shelf");
});

test.afterAll(clear);

test("shows the frame, true states, the count and the kind filter", async ({ page }) => {
  await expect(page.getByRole("heading", { name: "Shelf", level: 1 })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Admin sections" })).toBeAttached();
  await expect(page.getByText(counted(await total()))).toBeVisible();
  await expect(card(page, FRESH)).toContainText("New, not live");
  await expect(card(page, GAMMA)).toContainText("Live");
  await page.getByRole("button", { name: "Games", exact: true }).click();
  await expect(card(page, GAMMA)).toBeVisible();
  await expect(card(page, ALPHA)).toHaveCount(0);
  await expect(page.getByText(counted(await total()))).toBeVisible();
});

test("an edit saves by itself and the card says so without a reload", async ({ page }) => {
  await open(page, GAMMA);
  await field(page, "Note").fill("Twice through.");
  await expect(words(page)).toHaveText("Unsaved changes");
  await saved(page);
  await done(page).click();
  await expect(drawer(page)).toBeHidden();
  await expect(card(page, GAMMA)).toContainText("Edited, not live");
  await page.reload();
  await open(page, GAMMA);
  await expect(field(page, "Note")).toHaveValue("Twice through.");
});

test("Done saves at once and closes", async ({ page }) => {
  await open(page, GAMMA);
  await field(page, "Note").fill("Quick.");
  await done(page).click();
  await expect(drawer(page)).toBeHidden();
  await expect(card(page, GAMMA)).toContainText("Edited, not live");
});

test("a new entry is stored only once valid, hidden, and its text stays text", async ({ page }) => {
  const title = `${PREFIX} <b>one</b>`;
  await add(page);
  await expect(drawer(page)).toContainText("Not saved yet");
  await expect(toggle(page)).toHaveAttribute("aria-checked", "false");
  await field(page, "Author, director or studio").fill("Someone");
  await expect(drawer(page).getByText("A title is required.").first()).toBeVisible();
  const before = await total();
  await field(page, "Title").fill(title);
  await saved(page);
  expect(await total()).toBe(before + 1);
  await expect(drawer(page).getByText("Visitors cannot see this.")).toBeVisible();
  await field(page, "Order").fill("9100");
  await saved(page);
  await done(page).click();
  await expect(card(page, title)).toContainText("Hidden");
  await expect(page.locator(CARDS).locator("b")).toHaveCount(0);
  await expect(page.getByText(counted(before + 1))).toBeVisible();
  expect(await stored(title)).toMatchObject({ private: true, position: 9100 });
  await open(page, title);
  await toggle(page).click();
  await saved(page);
  await page.reload();
  await expect(card(page, title)).toContainText("New, not live");
  expect(await stored(title)).toMatchObject({ private: false });
});

test("showing a new entry before its first save is kept", async ({ page }) => {
  const title = `${PREFIX} shown at once`;
  await add(page);
  await expect(toggle(page)).toBeEnabled();
  await toggle(page).click();
  await expect(toggle(page)).toHaveAttribute("aria-checked", "true");
  await field(page, "Title").fill(title);
  await saved(page);
  await expect(drawer(page)).toContainText("Visitors see this after the next Make it live.");
  await done(page).click();
  await expect(card(page, title)).toContainText("New, not live");
  expect(await stored(title)).toMatchObject({ private: false });
});

test("an empty new drawer closes and stores nothing", async ({ page }) => {
  const before = await total();
  await add(page);
  await page.keyboard.press("Escape");
  await expect(drawer(page)).toBeHidden();
  await page.reload();
  await expect(page.getByText(counted(before))).toBeVisible();
  expect(await total()).toBe(before);
});

test("a link that is not https is named, keeps the drawer open and stores nothing", async ({
  page,
}) => {
  await open(page, GAMMA);
  await field(page, "Link").fill("javascript:alert(1)");
  await expect(drawer(page).getByText("The link must be a https URL.").first()).toBeVisible();
  await done(page).click();
  await expect(drawer(page)).toBeVisible();
  await axe(page, "invalid");
  await drawer(page).getByRole("button", { name: "Discard mine and reload" }).click();
  await expect(drawer(page)).toBeHidden();
  await add(page);
  await field(page, "Title").fill(`${PREFIX} bad link`);
  await field(page, "Link").fill("javascript:alert(1)");
  await expect(drawer(page).getByText("The link must be a https URL.").first()).toBeVisible();
  expect(await stored(`${PREFIX} bad link`)).toBeUndefined();
});

test("text that is too long is refused at its field and never cut", async ({ page }) => {
  await open(page, GAMMA);
  const note = "n".repeat(2001);
  await field(page, "Note").fill(note);
  await expect(drawer(page).getByText("The note can be at most 2000 characters.")).toBeVisible();
  await field(page, "Author, director or studio").fill("c".repeat(301));
  await expect(drawer(page).getByText("The maker can be at most 300 characters.")).toBeVisible();
  await expect(field(page, "Note")).toHaveValue(note);
  await axe(page, "too long");
  expect(await stored(GAMMA)).toMatchObject({ note: null });
});

test("two tabs: the second is told, keeps what it typed and can overwrite", async ({
  page,
  context,
}) => {
  const other = await context.newPage();
  await other.goto("/shelf");
  await open(page, BETA);
  await open(other, BETA);
  await field(page, "Note").fill("first");
  await saved(page);
  const refused = other.waitForResponse((each) => each.url().endsWith("/shelf/save"));
  await field(other, "Note").fill("second");
  expect((await refused).status()).toBe(409);
  await expect(drawer(other)).toContainText("changed somewhere else");
  await expect(words(other)).toHaveText("Not saved. Changed elsewhere.");
  await expect(status(other)).toHaveText("Not saved. Changed elsewhere.");
  await expect(field(other, "Note")).toHaveValue("second");
  expect(await stored(BETA)).toMatchObject({ note: "first" });
  await axe(other, "conflict");
  await drawer(other).getByRole("button", { name: "Overwrite with mine" }).click();
  await saved(other);
  await page.reload();
  await open(page, BETA);
  await expect(field(page, "Note")).toHaveValue("second");
});

test("remove asks once, says what visitors see, and removes", async ({ page }) => {
  await open(page, ALPHA);
  const remove = drawer(page).getByRole("button", { name: "Remove", exact: true });
  await remove.click();
  await expect(drawer(page)).toContainText("until the next Make it live");
  await expect(drawer(page).getByRole("button", { name: "Keep it" })).toBeFocused();
  await axe(page, "remove");
  await drawer(page).getByRole("button", { name: "Keep it" }).click();
  await remove.click();
  await drawer(page).getByRole("button", { name: "Yes, remove it" }).click();
  await expect(drawer(page)).toBeHidden();
  await expect(card(page, ALPHA)).toHaveCount(0);
  await page.reload();
  await expect(card(page, ALPHA)).toHaveCount(0);
});

test("a remove in a stale tab is refused", async ({ page, context }) => {
  const other = await context.newPage();
  await other.goto("/shelf");
  await open(other, ALPHA);
  await open(page, ALPHA);
  await field(page, "Note").fill("newer");
  await saved(page);
  await drawer(other).getByRole("button", { name: "Remove", exact: true }).click();
  await drawer(other).getByRole("button", { name: "Yes, remove it" }).click();
  await expect(drawer(other).getByRole("alert")).toContainText("changed somewhere else");
  expect(await stored(ALPHA)).toMatchObject({ note: "newer" });
});

test("moves one place by keyboard, keeps focus, and saves afterwards", async ({ page }) => {
  const swapped = [BETA, ALPHA, GAMMA, FRESH];
  expect(await order(page)).toEqual([ALPHA, BETA, GAMMA, FRESH]);
  await open(page, FRESH);
  await expect(drawer(page).getByRole("button", { name: "Move later" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await open(page, ALPHA);
  const later = drawer(page).getByRole("button", { name: "Move later" });
  await later.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => order(page)).toEqual(swapped);
  await expect(page.getByText("Moved later.")).toBeAttached();
  await expect(later).toBeFocused();
  await field(page, "Note").fill("after the move");
  await saved(page);
  await page.reload();
  expect(await order(page)).toEqual(swapped);
});

test("a lost connection is said, retried and recovered", async ({ page }) => {
  await open(page, GAMMA);
  await page.route(SAVE, (route) => route.abort());
  await field(page, "Note").fill("offline");
  await expect(drawer(page)).toContainText("Trying again", { timeout: 10_000 });
  await axe(page, "retrying");
  await page.unroute(SAVE);
  await saved(page);
});

test("a remove or move without a connection says so and changes nothing", async ({ page }) => {
  await open(page, ALPHA);
  await page.route(SAVE, (route) => route.abort());
  await drawer(page).getByRole("button", { name: "Move later" }).click();
  await expect(drawer(page).getByRole("alert")).toContainText("Could not reach");
  await drawer(page).getByRole("button", { name: "Remove", exact: true }).click();
  await drawer(page).getByRole("button", { name: "Yes, remove it" }).click();
  await expect(drawer(page).getByRole("alert")).toContainText("Could not reach");
  expect(await stored(ALPHA)).toMatchObject({ position: 9001 });
  await expect(words(page)).toHaveText("Not saved. Connection lost.");
  await page.unroute(SAVE);
  await drawer(page).getByRole("button", { name: "Yes, remove it" }).click();
  await expect(card(page, ALPHA)).toHaveCount(0);
  await expect(words(page)).toHaveText(/^(All edits saved|Everything is live)$/);
  await expect(page.locator(".adm-save [role=status]")).toHaveText("All edits saved");
});

test("a failed move outlasts a later good save of the same entry", async ({ page }) => {
  await open(page, ALPHA);
  await page.route(SAVE, (route) =>
    route.request().postDataJSON().value.op === "move" ? route.abort() : route.continue(),
  );
  await drawer(page).getByRole("button", { name: "Move later" }).click();
  await expect(words(page)).toHaveText("Not saved. Connection lost.");
  const answer = page.waitForResponse((each) => each.url().endsWith("/shelf/save"));
  await field(page, "Note").fill("saved after the failed move");
  expect((await answer).status()).toBe(200);
  await expect(words(page)).toHaveText("Not saved. Connection lost.");
  await expect(status(page)).toHaveText("");
  await page.keyboard.press("Escape");
  await expect(drawer(page)).toBeHidden();
  await expect(words(page)).toHaveText("Not saved. Connection lost.");
  await expect(words(page)).toBeVisible();
});

test("behind an open drawer the top bar is neither announced nor reachable", async ({
  page,
  browserName,
}) => {
  await open(page, GAMMA);
  await field(page, "Note").fill("said in the drawer");
  await saved(page);
  await expect(page.locator(".adm-save [role=status]")).toHaveText("");
  await expect(page.locator("[role=status]").filter({ hasText: "All edits saved" })).toHaveCount(1);
  const link = page.locator('.adm-actions a[href="/live"]');
  const reached = await link.evaluate((element) => {
    (element as HTMLElement).focus();
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return { focused: document.activeElement === element, hit: element.contains(hit) };
  });
  expect(reached).toEqual({ focused: false, hit: false });
  if (browserName === "chromium") {
    const session = await page.context().newCDPSession(page);
    const { result } = await session.send("Runtime.evaluate", {
      expression: "document.querySelector('.adm-save-words')",
    });
    const { nodes } = await session.send("Accessibility.getPartialAXTree", {
      objectId: result.objectId,
      fetchRelatives: false,
    });
    expect(nodes[0]?.ignored).toBe(true);
    expect(nodes[0]?.ignoredReasons?.map((each) => each.name)).toContain("activeModalDialog");
  }
  await page.keyboard.press("Escape");
  await expect(drawer(page)).toBeHidden();
  await expect(page.locator(".adm-save [role=status]")).toHaveText("");
});

test("typing on is announced once per pause, not per key", async ({ page }) => {
  await open(page, GAMMA);
  await page.evaluate(() => {
    const heard: string[] = [];
    Object.assign(window, { heard });
    new MutationObserver((changes) => {
      for (const { target } of changes) {
        const region = (target instanceof Element ? target : target.parentElement)?.closest(
          "[role=status]",
        );
        if (region?.textContent) heard.push(region.textContent);
      }
    }).observe(document.body, { childList: true, characterData: true, subtree: true });
  });
  const note = field(page, "Note");
  await note.click();
  await note.pressSequentially("one pause");
  await saved(page);
  await note.pressSequentially(" and two");
  await expect(status(page)).toHaveText("");
  await saved(page);
  const heard = await page.evaluate(() => (window as unknown as { heard: string[] }).heard);
  expect(heard).toEqual(["All edits saved", "All edits saved"]);
});

test("keyboard only: add, type a title, close, and land where it started", async ({
  page,
  browserName,
}) => {
  const tab = browserName === "webkit" ? "Alt+Tab" : "Tab";
  const opener = page.getByRole("button", { name: "Add to shelf" });
  await opener.focus();
  await page.keyboard.press("Enter");
  await expect(drawer(page)).toBeVisible();
  const title = field(page, "Title");
  const focused = () => title.evaluate((el) => el === document.activeElement);
  for (let press = 0; press < 5 && !(await focused()); press += 1) {
    await page.keyboard.press(tab);
  }
  await page.keyboard.type(`${PREFIX} Typed`);
  await page.keyboard.press("Escape");
  await expect(drawer(page)).toBeHidden();
  await expect(opener).toBeFocused();
  await expect(card(page, `${PREFIX} Typed`)).toBeVisible();
});

test("a second Escape with an unsaved problem brings the drawer back, usable", async ({ page }) => {
  await open(page, GAMMA);
  await field(page, "Title").fill("");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(drawer(page)).toBeVisible();
  expect(await drawer(page).evaluate((el) => el.matches(":modal"))).toBe(true);
  await field(page, "Title").fill(GAMMA);
  await saved(page);
  await page.keyboard.press("Escape");
  await expect(drawer(page)).toBeHidden();
  await open(page, GAMMA);
});

test("status moves an entry between the groups", async ({ page }) => {
  await open(page, GAMMA);
  await drawer(page).getByRole("combobox", { name: "Status" }).selectOption("undated");
  await saved(page);
  await done(page).click();
  await expect(page.getByRole("heading", { name: "No dates yet" })).toBeVisible();
});

test("the list and both drawers have no axe finding and every control is labelled", async ({
  page,
}) => {
  const labels = async () =>
    unlabelledControls(await drawer(page).innerHTML()).filter(
      (problem) => !problem.endsWith("no placeholder"),
    );
  await axe(page, "list");
  await open(page, GAMMA);
  await axe(page, "edit drawer");
  expect(await labels()).toEqual([]);
  await page.keyboard.press("Escape");
  await add(page);
  await axe(page, "add drawer");
  expect(await labels()).toEqual([]);
});

test("an empty shelf and an empty filter say what to do", async ({ page }) => {
  await clear();
  test.skip((await total()) > 0, "the database holds entries this spec did not make");
  await page.reload();
  await expect(page.getByText("Press Add to shelf")).toBeVisible();
  await axe(page, "empty");
  await page.getByRole("button", { name: "Films", exact: true }).click();
  await axe(page, "empty filtered");
});

for (const width of [390, 768, 1440]) {
  for (const colorScheme of ["dark", "light"] as const) {
    test(`no sideways overflow and no axe finding at ${width} ${colorScheme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await page.reload();
      const fits = () =>
        page.evaluate(() => {
          const wide = [document.documentElement, ...document.querySelectorAll("dialog[open]")];
          return wide.every((el) => el.scrollWidth <= el.clientWidth);
        });
      expect(await fits()).toBe(true);
      await axe(page, "list");
      await open(page, ALPHA);
      expect(await fits()).toBe(true);
      await axe(page, "drawer");
    });
  }
}

test("hiding a live entry says visitors still see it, and the card says it is leaving", async ({
  page,
}) => {
  await open(page, GAMMA);
  await toggle(page).click();
  await expect(drawer(page)).toContainText("Visitors still see it until the next Make it live.");
  await saved(page);
  await done(page).click();
  await expect(card(page, GAMMA)).toContainText("Leaving at the next release");
});

for (const width of [390, 1440]) {
  test(`Done, and a failed save, are in view in the drawer at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: width < 800 ? 844 : 900 });
    await open(page, GAMMA);
    await expect(done(page)).toBeInViewport({ ratio: 1 });
    await expect(drawer(page).locator(".adm-save-here p:not(.adm-hidden)")).toHaveCount(0);
    await field(page, "Title").fill("");
    await page.keyboard.press("Escape");
    await expect(
      drawer(page).getByRole("button", { name: "Discard mine and reload" }),
    ).toBeInViewport({ ratio: 1 });
    await expect(drawer(page).locator(".adm-save-here p:not(.adm-hidden)")).toBeInViewport({
      ratio: 1,
    });
    for (const name of ["Note", "Order"]) {
      await field(page, name).focus();
      await expect
        .poll(() =>
          field(page, name).evaluate((el) => {
            const box = el.getBoundingClientRect();
            return document.elementFromPoint(box.x + 5, box.y + box.height / 2) === el;
          }),
        )
        .toBe(true);
    }
  });
}

test("/shelf/save refuses a foreign Origin, a plain form and a body it cannot read", async ({
  request,
}) => {
  const before = await total();
  const value = { op: "save", id: null, kind: "book", title: `${PREFIX} refused` };
  const body = { save: "e2e-shelf-refused", version: null, value };
  const foreign = await request.post("/shelf/save", {
    headers: { Origin: "http://evil.example" },
    data: body,
  });
  expect(foreign.status()).toBe(403);
  const form = await request.post("/shelf/save", { headers: ORIGIN, form: { title: "x" } });
  expect(form.status()).toBe(415);
  const unreadable = await request.post("/shelf/save", { headers: ORIGIN, data: { save: "x" } });
  expect(unreadable.status()).toBe(400);
  const incomplete = await request.post("/shelf/save", { headers: ORIGIN, data: body });
  expect(incomplete.status()).toBe(422);
  expect(await total()).toBe(before);
});

test("an essay snapshots the shown shelf by value", async ({ page }) => {
  const title = `${PREFIX} snapshot`;
  await asOwner(
    (owner) => owner.sql`insert into media_entries (kind, title, started_on, private)
      values ('book', ${title}, '2026-12-01', false)`,
  );
  await page.goto("/writing/new");
  await page.getByLabel("Title", { exact: true }).fill("Snapshot draft");
  await page.getByLabel("Slug").fill("snapshot-draft");
  await page.getByLabel("Summary").fill("A summary.");
  await page.getByLabel("Body (Markdown)").fill("Body.");
  await page.getByRole("button", { name: "Snapshot shelf" }).click();
  await expect(page).toHaveURL(/preview=1/);
  await expect(page.getByLabel(/Other front matter/)).toHaveValue(new RegExp(title));
  await asOwner(
    (owner) =>
      owner.sql`update media_entries set title = ${`${PREFIX} renamed`} where title = ${title}`,
  );
  await page.reload();
  await expect(page.getByLabel(/Other front matter/)).toHaveValue(new RegExp(title));
});
