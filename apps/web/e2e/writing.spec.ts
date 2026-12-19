import { expect, test } from "./fixtures";

const AGENT = "where-does-an-agent-wake-up";
const RENAMED = "a-renamed-sample-essay";
const WITHDRAWN = "a-withdrawn-sample-essay";

test.describe("writing index", () => {
  test("groups every published essay by year, newest first, and omits drafts and withdrawn", async ({
    page,
  }) => {
    await page.goto("/writing");
    const years = await page.locator(".year-heading").allTextContents();
    expect(years).toEqual(["2026", "2025", "2024"]);
    await expect(page.locator(".essay")).toHaveCount(5);
    const body = await page.locator("main").innerText();
    expect(body).not.toContain("never publishes");
    expect(body).not.toContain("withdrawn sample");
    await expect(page.getByRole("link", { name: "Where does an agent wake up?" })).toHaveAttribute(
      "href",
      `/writing/${AGENT}`,
    );
  });

  test("a topic filter is its own URL and works with script disabled", async ({ browser }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    await page.goto("/writing");
    await page
      .getByRole("navigation", { name: "Filter by topic" })
      .getByRole("link", { name: "agents" })
      .click();
    await expect(page).toHaveURL(/\/writing\/by\/topic\/agents$/);
    await expect(page.locator(".essay")).toHaveCount(2);
    await page
      .getByRole("navigation", { name: "Filter by year" })
      .getByRole("link", { name: "2025" })
      .click();
    await expect(page).toHaveURL(/\/writing\/by\/topic\/agents\/year\/2025$/);
    await expect(page.locator(".essay")).toHaveCount(1);
    await expect(page.getByRole("link", { name: "A renamed sample essay" })).toBeVisible();
    await expect(page.locator('[aria-current="true"]')).toHaveCount(2);
    await context.close();
  });

  test("a year filter and a missing filter", async ({ page, request }) => {
    await page.goto("/writing/by/year/2024");
    await expect(page.locator(".essay")).toHaveCount(1);
    await expect(
      page.getByRole("link", { name: "A clean install is a useful constraint" }),
    ).toBeVisible();
    expect((await request.get("/writing/by/topic/rust/year/2025")).status()).toBe(404);
    expect((await request.get("/writing/by/year/1999")).status()).toBe(404);
  });

  test("tags with no ASCII letter or a shared cleaned form get their own topic pages", async ({
    page,
    request,
  }) => {
    await page.goto("/writing");
    const nav = page.getByRole("navigation", { name: "Filter by topic" });
    for (const [label, slug] of [
      ["日本語", "t-77710aed"],
      ["C++", "c-cedb1bac"],
      ["C", "c"],
    ] as const) {
      await expect(nav.getByRole("link", { name: label, exact: true })).toHaveAttribute(
        "href",
        `/writing/by/topic/${slug}`,
      );
      const response = await request.get(`/writing/by/topic/${slug}`);
      expect(response.status()).toBe(200);
      const policy = response.headers()["content-security-policy"] ?? "";
      expect(policy).toContain("script-src 'self'");
      expect(policy).not.toContain("unsafe-inline");
    }
    const moved = await request.get("/writing/by/topic/c%2Dcedb1bac", { maxRedirects: 0 });
    expect(moved.status()).toBe(308);
    expect(new URL(moved.headers().location ?? "", "http://localhost").pathname).toBe(
      "/writing/by/topic/c-cedb1bac",
    );
  });

  test("header links go to real routes", async ({ page, request }) => {
    await page.goto("/writing");
    const hrefs = await page
      .getByRole("navigation", { name: "Primary" })
      .getByRole("link")
      .evaluateAll((links) => links.map((link) => link.getAttribute("href") ?? ""));
    expect(hrefs).toEqual(["/", "/writing", "/projects", "/shelf", "/about"]);
    for (const href of hrefs) expect((await request.get(href)).status()).toBe(200);
  });
});

test.describe("status codes", () => {
  test("a withdrawn slug answers 410 with its own strict policy", async ({ request }) => {
    for (const slug of [WITHDRAWN, "a-withdrawn-sample-first-title"]) {
      const response = await request.get(`/writing/${slug}`);
      expect(response.status()).toBe(410);
      expect(await response.text()).toContain("This essay was withdrawn.");
      expect(response.headers()["content-security-policy"]).toContain("default-src 'none'");
      expect(response.headers()["content-security-policy"]).not.toContain("style-src 'self'");
    }
  });

  test("a withdrawn page renders under its policy without a violation", async ({ page }) => {
    const response = await page.goto(`/writing/${WITHDRAWN}`);
    expect(response?.status()).toBe(410);
    await expect(page.getByRole("heading", { name: "This essay was withdrawn." })).toBeVisible();
  });

  test("a previous slug answers 308 to the current one", async ({ request, page }) => {
    const response = await request.get("/writing/an-older-name-for-the-sample", {
      maxRedirects: 0,
    });
    expect(response.status()).toBe(308);
    expect(response.headers().location).toMatch(new RegExp(`/writing/${RENAMED}$`));
    await page.goto("/writing/an-older-name-for-the-sample");
    await expect(page).toHaveURL(new RegExp(`/writing/${RENAMED}$`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("A renamed sample essay");
  });

  test("every writing route carries one strict policy and no inline script is blocked", async ({
    page,
    request,
  }) => {
    for (const path of [
      "/writing",
      "/writing/by/topic/agents",
      "/writing/by/year/2026",
      `/writing/${AGENT}`,
    ]) {
      const response = await request.get(path);
      expect(response.status()).toBe(200);
      const policy = response.headers()["content-security-policy"] ?? "";
      expect(policy).toContain("script-src 'self'");
      expect(policy).toContain("style-src 'self'");
      expect(policy).not.toContain("unsafe-inline");
      await page.goto(path);
    }
  });
});
