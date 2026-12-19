import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

type Stop = {
  tag: string;
  name: string;
  inMain: boolean;
  outlineStyle: string;
  outlineWidth: string;
};

const HEADER_STOPS = [
  "Skip to content",
  "armansinghal.com",
  "Home",
  "Writing",
  "Projects",
  "Shelf",
  "About",
  "Search",
  "Dark mode",
];
const ESSAY_TITLES = [
  "Where does an agent wake up?",
  "One Markdown file, five exits",
  "The second life of a saved link",
  "A clean install is a useful constraint",
];
const PROJECT_REFERENCES = ["Project 1, troupekit", "Project 2, MD2X", "Project 3, sift"];
const MAX_TABS = 40;

function focused(page: Page): Promise<Stop> {
  return page.evaluate(() => {
    const node = document.activeElement as HTMLElement;
    const style = getComputedStyle(node);
    const name = node.getAttribute("aria-label") ?? node.textContent?.replace(/\s+/g, " ").trim();
    return {
      tag: node.tagName.toLowerCase(),
      name: name ?? "",
      inMain: Boolean(node.closest("main")),
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
    };
  });
}

async function tabThrough(page: Page, until: string): Promise<Stop[]> {
  const stops: Stop[] = [];
  for (let i = 0; i < MAX_TABS; i++) {
    await page.keyboard.press("Tab");
    const stop = await focused(page);
    stops.push(stop);
    if (stop.name === until) return stops;
  }
  throw new Error(`Tab never reached ${until}: ${stops.map((s) => s.name).join(" | ")}`);
}

test.describe("A02 keyboard order on the home page", () => {
  test("Tab reaches the skip link first, then header, switch, essays and project references", async ({
    page,
  }) => {
    await page.goto("/");
    const stops = await tabThrough(page, "Project index");
    const names = stops.map((stop) => stop.name);

    expect(names.slice(0, HEADER_STOPS.length)).toEqual(HEADER_STOPS);
    for (const title of ESSAY_TITLES) expect(names).toContain(title);
    for (const reference of PROJECT_REFERENCES) expect(names).toContain(reference);
    const firstEssay = names.indexOf(ESSAY_TITLES[0] as string);
    const firstReference = names.indexOf(PROJECT_REFERENCES[0] as string);
    expect(firstReference).toBeGreaterThan(firstEssay);
    expect(firstEssay).toBeGreaterThan(HEADER_STOPS.length - 1);

    for (const stop of stops) {
      const visible = stop.outlineStyle !== "none" && stop.outlineWidth !== "0px";
      expect(visible, `${stop.name} has a visible focus outline`).toBe(true);
    }
  });

  test("the skip link moves focus into main so the next Tab skips the header", async ({ page }) => {
    await page.goto("/");
    await page.keyboard.press("Tab");
    expect((await focused(page)).name).toBe("Skip to content");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#main$/);

    await page.keyboard.press("Tab");
    const next = await focused(page);
    expect(next.inMain, `next stop after the skip link was ${next.name}`).toBe(true);
    expect(next.name).toBe("GitHub");
  });
});
