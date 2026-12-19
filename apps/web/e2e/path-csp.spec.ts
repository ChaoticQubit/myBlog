import assert from "node:assert/strict";
import { connect } from "node:net";
import { expect, test } from "./fixtures";

const SLUG = "where-does-an-agent-wake-up";
const ESSAY = `/writing/${SLUG}`;

type Case = { name: string; url: string; status: number; settles: string; redirects: boolean };

const cases: Case[] = [
  { name: "canonical essay", url: ESSAY, status: 200, settles: ESSAY, redirects: false },
  {
    name: "essay with an encoded hyphen",
    url: "/writing/where%2Ddoes-an-agent-wake-up",
    status: 200,
    settles: ESSAY,
    redirects: true,
  },
  {
    name: "essay with a lower case hex escape",
    url: "/writing/where%2ddoes-an-agent-wake-up",
    status: 200,
    settles: ESSAY,
    redirects: true,
  },
  {
    name: "essay in capitals",
    url: `/WRITING/${SLUG}`,
    status: 404,
    settles: `/WRITING/${SLUG}`,
    redirects: false,
  },
  {
    name: "essay slug in capitals",
    url: "/writing/WHERE-does-an-agent-wake-up",
    status: 404,
    settles: "/writing/WHERE-does-an-agent-wake-up",
    redirects: false,
  },
  { name: "missing page", url: "/nope", status: 404, settles: "/nope", redirects: false },
];

test.describe("every page keeps its own CSP whatever the path spelling", () => {
  for (const { name, url, status, settles, redirects } of cases) {
    test(`${name}: ${url}`, async ({ page, guard, browserName }) => {
      const response = await page.goto(url);
      expect(response?.status()).toBe(status);
      if (browserName === "chromium") {
        expect(Boolean(response?.request().redirectedFrom())).toBe(redirects);
      }
      expect(decodeURIComponent(new URL(page.url()).pathname)).toBe(settles);

      const toggle = page.getByRole("button", { name: "Dark mode" });
      const before = await page.evaluate(() => document.documentElement.dataset.theme);
      await toggle.click();
      await expect
        .poll(() => page.evaluate(() => document.documentElement.dataset.theme))
        .not.toBe(before);
      await guard.assertCleanThenStop();
    });
  }
});

test.describe("the proxy redirects a non-canonical path before any page header applies", () => {
  for (const { url, settles } of cases.filter((entry) => entry.redirects)) {
    test(`308 for ${url}`, async ({ request }) => {
      const response = await request.get(url, { maxRedirects: 0 });
      expect(response.status()).toBe(308);
      expect(new URL(response.headers().location ?? "", "http://localhost").pathname).toBe(settles);
    });
  }
});

function rawGet(baseURL: string, target: string): Promise<{ status: number; location?: string }> {
  const { hostname, port } = new URL(baseURL);
  return new Promise((resolve, reject) => {
    const socket = connect({ host: hostname, port: Number(port) });
    let data = "";
    socket.setEncoding("utf8");
    socket.on("connect", () =>
      socket.write(
        `GET ${target} HTTP/1.1\r\nHost: ${hostname}:${port}\r\nConnection: close\r\n\r\n`,
      ),
    );
    socket.on("data", (chunk) => {
      data += chunk;
    });
    socket.on("error", reject);
    socket.on("close", () => {
      const head = data.split("\r\n\r\n")[0] ?? "";
      const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(head)?.[1]);
      const location = /^location: (.*)$/im.exec(head)?.[1]?.trim();
      resolve({ status, location });
    });
  });
}

test.describe("no redirect ever leaves the site's own origin", () => {
  const hostile = [
    "//evil.example/%2D",
    "///evil.example/%2D",
    "/\\evil.example/%2D",
    "/%2Dx//evil.example",
    "/writing/where%2Ddoes-an-agent-wake-up",
  ];
  for (const target of hostile) {
    test(`Location of raw request ${target}`, async ({ baseURL }) => {
      assert(baseURL);
      const { status, location } = await rawGet(baseURL, target);
      expect(Number.isInteger(status)).toBe(true);
      if (location === undefined) return;
      expect(location.startsWith("//")).toBe(false);
      expect(location.startsWith("/\\")).toBe(false);
      expect(new URL(location, baseURL).origin).toBe(new URL(baseURL).origin);
    });
  }
});
