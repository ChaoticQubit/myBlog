import { expect, test } from "./fixtures";

const EMPTY = process.env.E2E_PROFILE === "empty";
const ORIGIN = EMPTY ? "http://localhost:3000" : "https://armansinghal.com";
const LIVE = "where-does-an-agent-wake-up";
const HIDDEN = ["a-sample-draft-never-published", "a-withdrawn-sample-essay"];

async function textOf(request: import("@playwright/test").APIRequestContext, path: string) {
  const response = await request.get(path, { maxRedirects: 0 });
  return { response, body: await response.text() };
}

function locs(xml: string): string[] {
  return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1] ?? "");
}

test.describe("A16 discovery routes", () => {
  if (EMPTY) {
    test("feed.xml is not found while nothing is released", async ({ request }) => {
      const { response } = await textOf(request, "/feed.xml");
      expect(response.status()).toBe(404);
    });

    test("sitemap.xml is empty while nothing is released", async ({ request }) => {
      const { response, body } = await textOf(request, "/sitemap.xml");
      expect(response.status()).toBe(200);
      expect(response.headers()["content-type"]).toContain("xml");
      expect(body).toContain("<urlset");
      expect(locs(body)).toEqual([]);
    });

    test("robots.txt names no sitemap while nothing is released", async ({ request }) => {
      const { response, body } = await textOf(request, "/robots.txt");
      expect(response.status()).toBe(200);
      expect(response.headers()["content-type"]).toContain("text/plain");
      expect(body).toContain("Allow: /");
      expect(body).not.toMatch(/Sitemap:|Host:|Disallow:\s*\/\s*$/m);
    });
  } else {
    test("feed.xml is RSS with canonical apex links", async ({ request }) => {
      const { response, body } = await textOf(request, "/feed.xml");
      expect(response.status()).toBe(200);
      expect(response.headers()["content-type"]).toContain("application/rss+xml");
      expect(body).toContain('<rss version="2.0"');
      const links = [...body.matchAll(/<link>([^<]+)<\/link>/g)].map((match) => match[1] ?? "");
      for (const link of links) expect(link.startsWith(`${ORIGIN}/`)).toBe(true);
      for (const slug of HIDDEN) expect(body).not.toContain(slug);
      expect(body).toContain(`<guid isPermaLink="true">${ORIGIN}/writing/${LIVE}</guid>`);
    });

    test("sitemap.xml lists public canonical pages only", async ({ request }) => {
      const { response, body } = await textOf(request, "/sitemap.xml");
      expect(response.status()).toBe(200);
      expect(response.headers()["content-type"]).toContain("xml");
      const urls = locs(body);
      for (const url of urls) {
        expect(url.startsWith(`${ORIGIN}/`)).toBe(true);
        expect(url).not.toMatch(/localhost|\?|#|\/admin|\/search/);
      }
      expect(urls).toContain(`${ORIGIN}/privacy`);
      expect(urls).toContain(`${ORIGIN}/writing`);
      for (const slug of HIDDEN) expect(body).not.toContain(slug);
      expect(urls).toContain(`${ORIGIN}/writing/${LIVE}`);
    });

    test("robots.txt allows crawling and names the sitemap", async ({ request }) => {
      const { response, body } = await textOf(request, "/robots.txt");
      expect(response.status()).toBe(200);
      expect(response.headers()["content-type"]).toContain("text/plain");
      expect(body).toContain(`Sitemap: ${ORIGIN}/sitemap.xml`);
      expect(body).not.toMatch(/Disallow:\s*\/\s*$/m);
    });
  }

  if (EMPTY) {
    test("every page but the home page is a 404 while nothing is released", async ({ page }) => {
      for (const path of ["/privacy", "/writing", "/projects", "/search", "/no-such-page"]) {
        const response = await page.goto(path);
        expect(response?.status(), path).toBe(404);
        await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
        await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
      }
      await expect(page.locator("main").getByRole("link")).toHaveCount(1);
    });
  } else {
    test("privacy page renders and never carries invented policy", async ({ page }) => {
      const response = await page.goto("/privacy");
      expect(response?.status()).toBe(200);
      await expect(page.getByRole("heading", { level: 1, name: "Privacy" })).toBeVisible();
      await expect(page.locator("main")).toContainText("Sample privacy statement");
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        "href",
        `${ORIGIN}/privacy`,
      );
    });

    test("an unknown route is a 404 that links to the writing and is not indexed", async ({
      page,
    }) => {
      const response = await page.goto("/no-such-page");
      expect(response?.status()).toBe(404);
      await expect(page.locator("main").getByRole("link", { name: "writing" })).toHaveAttribute(
        "href",
        "/writing",
      );
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
    });

    test("a page has the canonical apex URL", async ({ page }) => {
      await page.goto("/writing");
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        "href",
        `${ORIGIN}/writing`,
      );
      await expect(
        page.locator('link[rel="alternate"][type="application/rss+xml"]'),
      ).toHaveAttribute("href", `${ORIGIN}/feed.xml`);
    });
  }

  test("pages declare an absolute social card that serves a PNG", async ({ page, request }) => {
    for (const path of EMPTY ? ["/"] : ["/writing", `/writing/${LIVE}`]) {
      await page.goto(path);
      const href = await page.locator('meta[property="og:image"]').getAttribute("content");
      expect(href, path).toMatch(new RegExp(`^${ORIGIN}/`));
      await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute(
        "content",
        "summary_large_image",
      );
      const response = await request.get(new URL(href ?? "", ORIGIN).pathname);
      expect(response.status(), href ?? "").toBe(200);
      expect(response.headers()["content-type"]).toContain("image/png");
      const bytes = await response.body();
      expect([...bytes.subarray(1, 4)]).toEqual([0x50, 0x4e, 0x47]);
    }
  });

  test("a card is not served for an unpublished essay", async ({ request }) => {
    for (const slug of HIDDEN) {
      const response = await request.get(`/writing/${slug}/opengraph-image`);
      expect(response.status()).toBe(404);
    }
  });
});
