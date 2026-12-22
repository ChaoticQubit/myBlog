import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { type Connection, connect as connectDb } from "@myblog/db/client";
import { DEFAULT_FEATURES } from "@myblog/site/features";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import {
  ADMIN_KEY,
  GITHUB_PORT,
  HOOK_PORT,
  LOCAL_DB_URL,
  PIN_PORT,
  TARGET_FILE,
  WRITING_ROOT,
} from "../playwright.config.ts";

function rawRequest(
  host: string,
  method = "GET",
  path = "/",
  headers: Record<string, string> = {},
  authed = true,
): Promise<number> {
  const cookie = authed ? { Cookie: `admin_key=${ADMIN_KEY}` } : {};
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: 4100,
        path,
        method,
        headers: { Host: host, ...cookie, ...headers },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on("error", reject);
    req.end();
  });
}

test("a GET with a good Host answers 200 with the security headers", async ({ request }) => {
  const res = await request.get("/");
  expect(res.status()).toBe(200);
  const headers = res.headers();
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(headers["referrer-policy"]).toBe("same-origin");
  expect(headers["cache-control"]).toContain("no-store");
  expect(headers["access-control-allow-origin"]).toBeUndefined();
});

test("the loopback address and plain localhost are refused with 403", async () => {
  expect(await rawRequest("127.0.0.1:4100")).toBe(403);
  expect(await rawRequest("localhost:4100")).toBe(403);
  expect(await rawRequest("other.localhost:4100")).toBe(403);
});

test("a foreign Host gets 403", async () => {
  expect(await rawRequest("evil.example:4100")).toBe(403);
  expect(await rawRequest("admin.localhost")).toBe(403);
  expect(await rawRequest("admin.localhost:4101")).toBe(403);
});

test("a POST with a foreign Origin gets 403", async ({ request }) => {
  const res = await request.post("/", { headers: { Origin: "http://evil.example" } });
  expect(res.status()).toBe(403);
  expect(res.headers()["x-frame-options"]).toBe("DENY");
});

test("a POST with no Origin gets 403", async ({ request }) => {
  const res = await request.post("/");
  expect(res.status()).toBe(403);
});

test("a POST with the matching Origin passes the proxy", async ({ request }) => {
  const res = await request.post("/", { headers: { Origin: "http://admin.localhost:4100" } });
  expect(res.status()).not.toBe(403);
});

test("the menu on the start page links every section, and a built one opens", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible();
  const menu = page.getByRole("navigation", { name: "Admin sections" });
  for (const label of [
    "Writing",
    "Projects",
    "Shelf",
    "Profile",
    "Résumé",
    "Unfinished",
    "Persona",
    "Health",
  ]) {
    await expect(menu.getByRole("link", { name: label })).toBeVisible();
  }
  await page.goto("/persona");
  await expect(page.getByRole("heading", { name: "Persona", level: 1 })).toBeVisible();
  expect((await page.request.get("/nope")).status()).toBe(404);
});

test.describe("the overview", () => {
  const PREFIX = "0 e2e-overview";
  const LONG = `${PREFIX} ${"averyveryverylongunbrokenword".repeat(5)}`;
  const KEYS = ["site_features", "site_identity"];
  const SHIPS = { timeout: 30_000 };
  type Sql = Connection["sql"];
  let kept: { key: string; value: unknown; public: boolean }[] = [];

  async function owner<T>(run: (sql: Sql) => Promise<T>): Promise<T> {
    const connection = connectDb("owner_admin", { DATABASE_URL_OWNER_ADMIN: LOCAL_DB_URL });
    try {
      return await run(connection.sql);
    } finally {
      await connection.close();
    }
  }

  const store = (key: string, value: unknown, shown = true) =>
    owner(async (sql) => {
      await sql`delete from settings where key = ${key}`;
      await sql`insert into settings (key, value, public)
        values (${key}, ${JSON.stringify(value)}::text::jsonb, ${shown})`;
    });
  const stats = (on: boolean) => store("site_features", { ...DEFAULT_FEATURES, stats: on });
  const addBook = (title: string) =>
    owner(async (sql) => {
      await sql`insert into media_entries (kind, title, private) values ('book', ${title}, false)`;
    });
  const clearBooks = () =>
    owner(async (sql) => {
      await sql`delete from media_entries where title like ${`${PREFIX}%`}`;
    });

  const sheet = (page: Page, name: string) =>
    page.locator(".adm-sheet").filter({ has: page.getByRole("heading", { name, exact: true }) });
  const topButton = (page: Page) => page.locator('.adm-actions a[href="/live"]');
  const drawer = (page: Page) => page.locator("dialog.adm-drawer[open]");

  /**
   * Makes live whatever earlier runs left waiting, so what a test adds is the first in its list.
   */
  async function shipAll(page: Page): Promise<void> {
    await page.goto("/");
    if ((await topButton(page).locator("b").count()) === 0) return;
    await topButton(page).click();
    await drawer(page).getByRole("button", { name: "Make it live" }).click();
    await expect(drawer(page).getByText("live now.")).toBeVisible(SHIPS);
  }

  async function violations(page: Page): Promise<string[]> {
    const found = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    return found.violations.map(
      (violation) => `${violation.id} ${violation.nodes.map((node) => node.target.join(" "))}`,
    );
  }

  test.beforeAll(async () => {
    await clearBooks();
    kept = await owner(
      (sql) => sql<typeof kept>`select key, value, public from settings where key in ${sql(KEYS)}`,
    );
    await owner(async (sql) => {
      await sql`insert into profile (name, body)
        values ('Sample Person', '{"version": 1, "blocks": []}') on conflict (id) do nothing`;
    });
  });

  test.afterEach(clearBooks);

  test.afterAll(async () => {
    await owner(async (sql) => {
      await sql`delete from settings where key in ${sql(KEYS)}`;
    });
    for (const row of kept) await store(row.key, row.value, row.public);
  });

  test("the Review button opens the top bar's drawer and gets focus back", async ({ page }) => {
    await stats(true);
    await shipAll(page);
    await addBook(`${PREFIX} waiting`);
    await page.goto("/");
    const waiting = sheet(page, "Waiting to go live");
    await expect(waiting.getByText(`${PREFIX} waiting`)).toBeVisible();
    const review = waiting.getByRole("link", { name: "Review" });
    await review.click();
    await expect(drawer(page).getByText(`${PREFIX} waiting`)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer(page)).toHaveCount(0);
    await expect(review).toBeFocused();
    await topButton(page).click();
    await expect(drawer(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(topButton(page)).toBeFocused();
  });

  test("making it live from there moves it to what went live, with no reload", async ({ page }) => {
    await stats(true);
    await shipAll(page);
    await addBook(`${PREFIX} shipped`);
    await page.goto("/");
    await page.evaluate(() => Object.assign(window, { notReloaded: true }));
    await sheet(page, "Waiting to go live").getByRole("link", { name: "Review" }).click();
    await drawer(page).getByRole("button", { name: "Make it live" }).click();
    await expect(drawer(page).getByText("1 change is live now.")).toBeVisible(SHIPS);
    await expect(sheet(page, "Waiting to go live")).toHaveCount(0);
    await expect(drawer(page).getByText("1 change is live now.")).toBeVisible();
    const went = sheet(page, "Went live recently");
    await expect(went.locator("li").first()).toContainText(`${PREFIX} shipped`);
    await expect(went.locator("li").first()).toContainText("Added to shelf");
    await page.keyboard.press("Escape");
    await expect(topButton(page)).toBeFocused();
    expect(await page.evaluate(() => "notReloaded" in window)).toBe(true);
  });

  test.describe("in a zone that is on another day than UTC", () => {
    const timeZone = new Date().getUTCHours() >= 12 ? "Pacific/Kiritimati" : "Etc/GMT+12";
    test.use({ timezoneId: timeZone });

    test("what went live is dated in the owner's zone", async ({ page }) => {
      await stats(true);
      await addBook(`${PREFIX} dated`);
      await shipAll(page);
      await page.goto("/");
      const time = sheet(page, "Went live recently").locator("time").first();
      const at = new Date((await time.getAttribute("datetime")) ?? "");
      const day = (zone: string) =>
        new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: zone }).format(
          at,
        );
      expect(day(timeZone)).not.toBe(day("UTC"));
      await expect(time).toHaveText(day(timeZone));
    });
  });

  test("a long title and a broken part fit a phone and pass axe in both themes", async ({
    page,
  }) => {
    await stats(true);
    await addBook(LONG);
    await store("site_identity", { name: 7 });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(sheet(page, "Waiting to go live").getByText(LONG)).toBeVisible();
    const attention = sheet(page, "Needs your attention");
    await expect(attention.getByRole("link", { name: "Open Settings" }).first()).toBeVisible();
    await expect(page.getByText("Visitor numbers will show here")).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.reload();
      expect(await violations(page)).toEqual([]);
    }
    await owner(async (sql) => {
      await sql`delete from settings where key = 'site_identity'`;
    });
  });

  test("with visitor stats off it offers to turn them on and keeps what waits", async ({
    page,
  }) => {
    await stats(false);
    await addBook(`${PREFIX} waiting`);
    await page.goto("/");
    await expect(page.getByText("Visitor stats are off")).toBeVisible();
    await expect(page.getByRole("link", { name: "Turn on stats" })).toHaveAttribute(
      "href",
      "/settings",
    );
    await expect(sheet(page, "Waiting to go live")).toBeVisible();
    await expect(sheet(page, "Went live recently")).toHaveCount(0);
    await expect(page.getByText("Visitor numbers will show here")).toHaveCount(0);
    expect(await violations(page)).toEqual([]);
  });

  test("a database that does not answer gives one sentence inside the frame", async ({ page }) => {
    await owner((sql) =>
      sql.begin(async (tx) => {
        await tx`lock table settings in access exclusive mode`;
        await page.goto("/");
        await expect(
          page.getByRole("main").getByRole("alert").filter({ hasText: "Your changes" }),
        ).toHaveText(
          "Your changes could not be read. Check that the database is running, then reload.",
        );
        await expect(page.getByText("Database not answering")).toBeVisible();
        await expect(page.getByRole("navigation", { name: "Admin sections" })).toBeVisible();
        await expect(topButton(page)).toContainText("not counted");
        await expect(page.locator(".adm-sheet")).toHaveCount(0);
      }),
    );
  });
});

test.describe("the menu", () => {
  const owner = () => connectDb("owner_admin", { DATABASE_URL_OWNER_ADMIN: LOCAL_DB_URL });
  let kept: { value: unknown } | undefined;

  async function storeFeatures(value: unknown): Promise<void> {
    const connection = owner();
    await connection.sql`delete from settings where key = 'site_features'`;
    if (value !== undefined) {
      await connection.sql`insert into settings (key, value)
        values ('site_features', ${JSON.stringify(value)}::jsonb)`;
    }
    await connection.close();
  }

  test.beforeAll(async () => {
    const connection = owner();
    const rows = await connection.sql<{ value: unknown }[]>`
      select value from settings where key = 'site_features'`;
    kept = rows[0];
    await connection.close();
  });

  test.afterAll(async () => {
    await storeFeatures(kept?.value);
  });

  test("marks the current page and the areas that are off, and reports the database", async ({
    page,
  }) => {
    await storeFeatures({ writing: true, shelf: false });
    await page.goto("/writing/new");
    const menu = page.getByRole("navigation", { name: "Admin sections" });
    await expect(menu.locator('[aria-current="page"]')).toHaveText("Writing");
    await expect(menu.getByRole("link", { name: "Shelf Off" })).toHaveAttribute("href", "/shelf");
    await expect(menu.getByRole("link", { name: "Writing", exact: true })).toBeVisible();
    await expect(page.getByText("Database connected")).toBeVisible();
    await expect(page.locator(".adm-top")).not.toContainText("Writing");
  });

  test("a broken settings row leaves the menu unmarked and says so", async ({ page }) => {
    await storeFeatures("on");
    await page.goto("/shelf");
    await expect(page.getByRole("alert").filter({ hasText: "could not be read" })).toBeVisible();
    await expect(page.getByRole("navigation").locator("em")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Shelf", level: 1 })).toBeVisible();
  });

  test("the skip link is the first stop and moves focus to the page", async ({ page }) => {
    await page.goto("/shelf");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("main")).toBeFocused();
  });

  test("on a phone a button opens the menu, focus moves in and Escape returns it", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/shelf");
    const button = page.getByRole("button", { name: "Menu" });
    const menu = page.getByRole("navigation", { name: "Admin sections" });
    await expect(menu).toBeHidden();
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await button.press("Enter");
    await expect(button).toHaveAttribute("aria-expanded", "true");
    await expect(menu.getByRole("link", { name: "Shelf" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(menu.getByRole("link", { name: "Unfinished" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(button).toBeFocused();
    await button.click();
    await button.click();
    await expect(menu).toBeHidden();
  });

  test("on a phone without JavaScript the menu is simply there", async ({ browser }) => {
    const context = await browser.newContext({
      javaScriptEnabled: false,
      viewport: { width: 390, height: 844 },
      storageState: await (await browser.newContext()).storageState(),
    });
    await context.addCookies([
      { name: "admin_key", value: ADMIN_KEY, domain: "admin.localhost", path: "/" },
    ]);
    const page = await context.newPage();
    await page.goto("/shelf");
    await expect(page.getByRole("navigation", { name: "Admin sections" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Menu" })).toBeHidden();
    await context.close();
  });
});

test.describe("the look", () => {
  const owner = () => connectDb("owner_admin", { DATABASE_URL_OWNER_ADMIN: LOCAL_DB_URL });
  let kept: { value: unknown } | undefined;

  test.beforeAll(async () => {
    const connection = owner();
    const rows = await connection.sql<{ value: unknown }[]>`
      select value from settings where key = 'site_identity'`;
    kept = rows[0];
    await connection.sql`delete from settings where key = 'site_identity'`;
    await connection.sql`insert into settings (key, value) values ('site_identity',
      ${JSON.stringify({ name: "Sample Person", origin: "https://site.example" })}::jsonb)`;
    await connection.close();
  });

  test.afterAll(async () => {
    const connection = owner();
    await connection.sql`delete from settings where key = 'site_identity'`;
    if (kept !== undefined) {
      await connection.sql`insert into settings (key, value)
        values ('site_identity', ${JSON.stringify(kept.value)}::jsonb)`;
    }
    await connection.close();
  });

  test("shows the site's name and address above the menu", async ({ page }) => {
    await page.goto("/shelf");
    const brand = page.locator(".adm-brand");
    await expect(brand.locator("strong")).toHaveText("Sample Person");
    await expect(brand).toContainText("site.example");
    await expect(brand.locator(".adm-mark")).toHaveText("S");
  });

  test("loads its own fonts and asks no font service", async ({ page }) => {
    const hosts = new Set<string>();
    const fonts = new Set<string>();
    page.on("request", (request) => {
      const url = new URL(request.url());
      hosts.add(url.host);
      if (request.resourceType() === "font") fonts.add(url.pathname);
    });
    await page.goto("/shelf");
    await page.evaluate(() => document.fonts.ready);
    expect([...hosts]).toEqual(["admin.localhost:4100"]);
    expect([...fonts].sort()).toEqual([
      "/fonts/hanken-grotesk-latin.woff2",
      "/fonts/newsreader-latin.woff2",
    ]);
    const heading = page.getByRole("heading", { name: "Shelf", level: 1 });
    expect(await heading.evaluate((node) => getComputedStyle(node).fontFamily)).toContain(
      "Hanken Grotesk",
    );
  });

  test("keeps the gallery of parts out of a production build", async ({ page }) => {
    expect((await page.request.get("/gallery")).status()).toBe(404);
  });

  test("opens the drawer, keeps focus inside and gives it back; tabs and switch answer keys", async ({
    page,
  }, testInfo) => {
    const parts = fileURLToPath(
      new URL("../../../packages/ui/src/admin/parts.tsx", import.meta.url),
    );
    const entry = testInfo.outputPath("harness.jsx");
    const bundle = testInfo.outputPath("harness.js");
    writeFileSync(
      entry,
      `import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Button, Drawer, SelectField, Switch, Tabs, TextArea, TextField } from ${JSON.stringify(parts)};

function Harness() {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState("one");
  const [on, setOn] = useState(false);
  const tabs = [{ value: "one", label: "One" }, { value: "two", label: "Two" }];
  return (
    <>
      <Button onClick={() => setOpen(true)}>Open</Button>
      <Drawer open={open} title="Panel" onClose={() => setOpen(false)}
        foot={<Button onClick={() => setOpen(false)}>Done</Button>}>
        <Button>Inside</Button>
        <TextField label="Name" />
        <SelectField label="Kind" options={[{ value: "book", label: "Book" }]} />
        <TextArea label="Note" />
      </Drawer>
      <Tabs label="Pick" tabs={tabs} value={tab} onChange={setTab}><p>panel {tab}</p></Tabs>
      <Switch label="Show" checked={on} onChange={setOn} />
    </>
  );
}
createRoot(document.getElementById("root")).render(<Harness />);
`,
    );
    const define = 'process.env.NODE_ENV="development"';
    execFileSync("bun", ["build", entry, "--outfile", bundle, "--define", define]);
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: "window.process = { env: {} };" });
    await page.addScriptTag({ path: bundle });

    const opener = page.getByRole("button", { name: "Open" });
    const dialog = page.getByRole("dialog", { name: "Panel" });
    await expect(dialog).toBeHidden();
    await opener.focus();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Inside" })).toBeFocused();
    const stops = [
      dialog.getByRole("textbox", { name: "Name" }),
      dialog.getByRole("combobox", { name: "Kind" }),
      dialog.getByRole("textbox", { name: "Note" }),
      dialog.getByRole("button", { name: "Done" }),
      dialog.getByRole("button", { name: "Inside" }),
    ];
    for (const stop of stops) {
      await page.keyboard.press("Tab");
      await expect(stop).toBeFocused();
    }
    for (const stop of stops.slice(0, -1).reverse()) {
      await page.keyboard.press("Shift+Tab");
      await expect(stop).toBeFocused();
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
    await page.keyboard.press("Enter");
    await dialog.getByRole("button", { name: "Done" }).press("Enter");
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();

    const one = page.getByRole("tab", { name: "One" });
    await one.focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("tab", { name: "Two" })).toBeFocused();
    await expect(page.getByRole("tab", { name: "Two" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tabpanel", { name: "Two" })).toHaveText("panel two");
    await page.keyboard.press("ArrowRight");
    await expect(one).toBeFocused();

    const toggle = page.getByRole("switch", { name: "Show" });
    await toggle.focus();
    await page.keyboard.press("Space");
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-checked", "false");
  });
});

test.describe("a target file left over from before", () => {
  test.use({ javaScriptEnabled: false });

  test.beforeAll(() => {
    writeFileSync(TARGET_FILE, "prod\n");
  });

  test.afterAll(async () => {
    rmSync(TARGET_FILE, { force: true });
    const connection = connectDb("owner_admin", { DATABASE_URL_OWNER_ADMIN: LOCAL_DB_URL });
    await connection.sql`delete from media_entries where title = 'e2e leftover book'`;
    await connection.close();
  });

  test("changes nothing: a plain form save lands in the local database", async ({ page }) => {
    await page.goto("/shelf");
    const add = page.locator("form.shelf-add");
    await add.getByLabel("Title").fill("e2e leftover book");
    await add.getByRole("button", { name: "Add entry" }).click();
    await expect(page.getByRole("status")).toContainText("Saved to the local database");
    await expect(page.getByText("PRODUCTION")).toHaveCount(0);
    const connection = connectDb("owner_admin", { DATABASE_URL_OWNER_ADMIN: LOCAL_DB_URL });
    const rows = await connection.sql<{ n: number }[]>`
      select count(*)::int as n from media_entries where title = 'e2e leftover book'`;
    await connection.close();
    expect(rows[0]?.n).toBe(1);
  });
});

test("the app answers 403 on a non-loopback address, which is where compose binds it", async () => {
  const external = Object.values(networkInterfaces())
    .flat()
    .find((i) => i && i.family === "IPv4" && !i.internal);
  test.skip(!external, "no non-loopback interface in this environment");
  const address = external?.address ?? "";
  const status = (host: string) =>
    new Promise<number>((resolve, reject) => {
      const req = httpRequest({
        host: address,
        port: 4100,
        path: "/",
        headers: { Host: host, Cookie: `admin_key=${ADMIN_KEY}` },
      });
      req.on("response", (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end();
    });
  expect(await status(`${address}:4100`)).toBe(403);
});

test("dev-server endpoints are 403 or 404 behind a foreign Host", async () => {
  const foreign = "evil.example:4100";
  const cases: [string, string][] = [
    ["GET", "/__nextjs_source-map?filename=x"],
    ["GET", "/__nextjs_server_status"],
    ["GET", "/__nextjs_attach-nodejs-inspector"],
    ["POST", "/__nextjs_restart_dev"],
    ["POST", "/_next/mcp"],
    ["GET", "/_next/mcp"],
  ];
  for (const [method, path] of cases) {
    expect([403, 404]).toContain(await rawRequest(foreign, method, path));
  }
});

test("dev-server endpoints are 403 or 404 behind the good Host too", async () => {
  const cases: [string, string, Record<string, string>][] = [
    ["GET", "/__nextjs_source-map?filename=x", {}],
    ["GET", "/__nextjs_attach-nodejs-inspector", {}],
    ["POST", "/__nextjs_restart_dev", { Origin: "http://admin.localhost:4100" }],
    ["POST", "/_next/mcp", { Origin: "http://admin.localhost:4100" }],
  ];
  for (const [method, path, headers] of cases) {
    expect(await rawRequest("admin.localhost:4100", method, path, headers)).toBe(404);
  }
});

test("a request with two Host headers gets 400", async () => {
  const reply = await new Promise<string>((resolve, reject) => {
    const socket = connect(4100, "127.0.0.1", () => {
      socket.write(
        `GET / HTTP/1.1\r\nHost: admin.localhost:4100\r\nHost: evil.example:4100\r\nCookie: admin_key=${ADMIN_KEY}\r\nConnection: close\r\n\r\n`,
      );
    });
    let data = "";
    socket.on("data", (chunk) => {
      data += chunk;
    });
    socket.on("close", () => resolve(data));
    socket.on("error", reject);
  });
  expect(reply.split("\r\n")[0]).toBe("HTTP/1.1 400 Bad Request");
  expect(reply.toLowerCase()).toContain("x-frame-options: deny");
});

test("an Origin of null is refused", async () => {
  expect(await rawRequest("admin.localhost:4100", "POST", "/shelf/save", { Origin: "null" })).toBe(
    403,
  );
});

test.describe("the access key", () => {
  const forged = { Origin: "http://admin.localhost:4100" };
  const host = "admin.localhost:4100";

  test("a request with forged Host and Origin but no cookie is refused", async () => {
    expect(await rawRequest(host, "GET", "/", forged, false)).toBe(403);
    expect(await rawRequest(host, "POST", "/shelf/save", forged, false)).toBe(403);
  });

  test("a wrong cookie is refused", async () => {
    expect(
      await rawRequest(
        host,
        "POST",
        "/shelf/save",
        { ...forged, Cookie: "admin_key=wrong" },
        false,
      ),
    ).toBe(403);
  });

  test("a wrong key in the query is refused and sets no cookie", async () => {
    const res = await fetchNoFollow(`/?key=${"0".repeat(64)}`);
    expect(res.status).toBe(403);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  test("the right key sets an HttpOnly SameSite=Strict session cookie and redirects without it", async () => {
    const res = await fetchNoFollow(`/writing?x=1&key=${ADMIN_KEY}`);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("http://admin.localhost:4100/writing?x=1");
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toBe(`admin_key=${ADMIN_KEY}; HttpOnly; SameSite=Strict; Path=/`);
    expect(cookie.toLowerCase()).not.toContain("max-age");
    expect(cookie.toLowerCase()).not.toContain("expires");
  });

  test("the key is never in a body or header except Set-Cookie", async () => {
    const exchange = await fetchNoFollow(`/?key=${ADMIN_KEY}`);
    const responses = [
      exchange,
      await fetchNoFollow("/", true),
      await fetchNoFollow("/writing", true),
      await fetchNoFollow("/nope", true),
      await fetchNoFollow("/"),
    ];
    for (const res of responses) {
      expect(await res.text()).not.toContain(ADMIN_KEY);
      for (const [name, value] of res.headers) {
        if (name.toLowerCase() !== "set-cookie") expect(value).not.toContain(ADMIN_KEY);
      }
    }
  });

  test("a browser given the key once keeps working without it", async ({ browser }) => {
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();
    expect((await page.goto("/"))?.status()).toBe(403);
    await page.goto(`/?key=${ADMIN_KEY}`);
    expect(page.url()).toBe("http://admin.localhost:4100/");
    await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible();
    const cookies = await context.cookies();
    expect(cookies.find((c) => c.name === "admin_key")).toMatchObject({
      httpOnly: true,
      sameSite: "Strict",
      expires: -1,
    });
    await context.close();
  });
});

async function fetchNoFollow(path: string, authed = false): Promise<Response> {
  return fetch(`http://admin.localhost:4100${path}`, {
    redirect: "manual",
    headers: authed ? { Cookie: `admin_key=${ADMIN_KEY}` } : {},
  });
}

const ORIGIN = { Origin: "http://admin.localhost:4100" };
const PIN_SHA = "b".repeat(40);
const PIN_FILE = "fn main() {}\nfn other() {}\nfn third() {}\n";

function blobSha(text: string): string {
  return createHash("sha1")
    .update(`blob ${Buffer.byteLength(text)}\0`)
    .update(text)
    .digest("hex");
}

function fakeGithub(): Server {
  const repo = (priv: boolean) => ({
    id: 7,
    private: priv,
    visibility: priv ? "private" : "public",
    default_branch: "main",
  });
  return createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const json = (body: unknown, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const path = url.pathname;
    if (path === "/repos/pub/lib") return json(repo(false));
    if (path === "/repos/priv/lib") return json(repo(true));
    if (/^\/repos\/(pub|priv)\/lib\/commits\//.test(path)) return json({ sha: PIN_SHA });
    if (path.startsWith("/repos/pub/lib/compare/")) return json({ status: "identical" });
    if (path === "/repos/pub/lib/contents/src/main.rs") {
      return json({
        type: "file",
        sha: blobSha(PIN_FILE),
        size: Buffer.byteLength(PIN_FILE),
        encoding: "base64",
        content: Buffer.from(PIN_FILE).toString("base64"),
      });
    }
    return json({ message: "Not Found" }, 404);
  });
}

const PUBLISHED = [
  "---",
  "title: Published one",
  "slug: published-one",
  "summary: Out.",
  "status: published",
  "date: 2026-12-12",
  "---",
  "",
  "Public text.",
  "",
].join("\n");

test.describe("writing", () => {
  let github: Server;

  test.beforeAll(async () => {
    github = fakeGithub();
    await new Promise<void>((done) => github.listen(PIN_PORT, "127.0.0.1", done));
  });

  test.afterAll(async () => {
    await new Promise((done) => github.close(done));
    rmSync(WRITING_ROOT, { recursive: true, force: true });
  });

  test.beforeEach(() => {
    rmSync(WRITING_ROOT, { recursive: true, force: true });
    mkdirSync(join(WRITING_ROOT, "content", "writing"), { recursive: true });
    writeFileSync(join(WRITING_ROOT, "content", "writing", "published-one.md"), PUBLISHED);
  });

  const draftFile = () => join(WRITING_ROOT, "drafts", "e2e-draft.md");

  async function writeDraft(page: Page, body = "Hello **world**.") {
    await page.goto("/writing/new");
    await page.getByLabel("Title").fill("E2E draft");
    await page.getByLabel("Slug").fill("e2e-draft");
    await page.getByLabel("Summary").fill("A summary.");
    await page.getByLabel("Body (Markdown)").fill(body);
  }

  test("lists drafts and published essays, and a saved draft persists", async ({ page }) => {
    await writeDraft(page);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page).toHaveURL(/\/writing\/e2e-draft\?place=drafts$/);
    expect(readFileSync(draftFile(), "utf8")).toContain("Hello **world**.");
    expect(existsSync(join(WRITING_ROOT, "content", "writing", "e2e-draft.md"))).toBe(false);

    await page.close();
    const back = await page.context().newPage();
    await back.goto("/writing");
    await expect(back.getByRole("link", { name: "E2E draft" })).toBeVisible();
    await expect(back.getByRole("link", { name: "Published one" })).toBeVisible();
    await back.getByRole("link", { name: "E2E draft" }).click();
    await expect(back.getByLabel("Body (Markdown)")).toHaveValue(/Hello \*\*world\*\*\./);
  });

  test("a draft is never part of the public content", async ({ page }) => {
    await writeDraft(page);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page).toHaveURL(/e2e-draft/);
    const { loadEssays } = await import("@myblog/content/load");
    const set = loadEssays({ root: WRITING_ROOT, env: { NODE_ENV: "production" } });
    expect(set.published.map((essay) => essay.front.slug)).toEqual(["published-one"]);
  });

  test("a save over a newer edit is refused with 409 and keeps the newer file", async ({
    page,
  }) => {
    await writeDraft(page);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page).toHaveURL(/e2e-draft/);
    await page.getByLabel("Body (Markdown)").fill("My stale edit.");
    const newer = readFileSync(draftFile(), "utf8").replace("Hello **world**.", "Newer elsewhere.");
    writeFileSync(draftFile(), newer);
    const [response] = await Promise.all([
      page.waitForResponse((res) => res.url().endsWith("/writing/edit")),
      page.getByRole("button", { name: "Save" }).click(),
    ]);
    expect(response.status()).toBe(409);
    expect(readFileSync(draftFile(), "utf8")).toBe(newer);
  });

  test("the preview is rendered by the server, safe, in both themes and at phone width", async ({
    page,
  }) => {
    await writeDraft(page, "Hello **bold**.\n\n<script>window.hacked = 1</script>\n");
    await page.getByRole("button", { name: "Preview" }).click();
    const preview = page.getByRole("region", { name: "Preview" });
    await expect(preview.locator("strong")).toHaveText("bold");
    await expect(preview.locator("script")).toHaveCount(0);
    expect(await page.evaluate(() => "hacked" in window)).toBe(false);
    expect(existsSync(draftFile())).toBe(false);

    const paper: Record<string, string> = {
      dark: "rgb(24, 25, 23)",
      light: "rgb(250, 248, 242)",
    };
    for (const theme of ["dark", "light"]) {
      await page.evaluate((t) => {
        document.documentElement.dataset.theme = t;
      }, theme);
      const color = await preview.evaluate((el) => getComputedStyle(el).backgroundColor);
      expect(color).toBe(paper[theme]);
    }
    await page.setViewportSize({ width: 375, height: 700 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });

  async function fillPin(page: Page, owner: string) {
    await page.getByLabel("Owner", { exact: true }).fill(owner);
    await page.getByLabel("Repository", { exact: true }).fill("lib");
    await page.getByLabel("Branch, tag or commit").fill("main");
    await page.getByLabel("Path in the repository").fill("src/main.rs");
    await page.getByLabel("First line").fill("1");
    await page.getByLabel("Last line").fill("2");
    await page.getByLabel("Id", { exact: true }).fill("entry");
    await page.getByLabel("Label", { exact: true }).fill("The entry point");
    await page.getByLabel("Primary source").check();
    await page.getByRole("button", { name: "Verify and insert pin" }).click();
  }

  test("a pin is inserted only after the resolver verifies it", async ({ page }) => {
    await writeDraft(page);
    await fillPin(page, "priv");
    await expect(page.getByRole("alert").filter({ hasText: "Pin not added" })).toBeVisible();
    await expect(page.getByLabel(/Other front matter/)).toHaveValue("");
    await expect(page.getByLabel("Title")).toHaveValue("E2E draft");

    await fillPin(page, "pub");
    await expect(page.getByRole("status").filter({ hasText: "Pin verified" })).toBeVisible();
    await expect(page.getByLabel(/Other front matter/)).toHaveValue(new RegExp(PIN_SHA));
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page).toHaveURL(/e2e-draft/);
    const saved = readFileSync(draftFile(), "utf8");
    expect(saved).toContain("repository: pub/lib");
    expect(saved).toContain(`commit: ${PIN_SHA}`);
  });

  test("a write is refused for a stale target, a bad key or a path in the slug", async ({
    request,
  }) => {
    const form = {
      displayedTarget: "local",
      key: "new-0123456789abcdef",
      base: "none",
      place: "drafts",
      intent: "save",
      title: "T",
      slug: "../../escape",
      summary: "",
      tags: "",
      status: "draft",
      date: "",
      extra: "",
      body: "x",
    };
    const post = (over: Record<string, string>) =>
      request.post("/writing/edit", {
        headers: ORIGIN,
        form: { ...form, ...over },
        maxRedirects: 0,
      });
    expect((await post({ displayedTarget: "prod" })).status()).toBe(409);
    expect((await post({ displayedTarget: "" })).status()).toBe(400);
    expect((await post({ key: "../x" })).status()).toBe(400);
    expect((await post({ place: "../etc" })).status()).toBe(400);
    expect((await post({})).status()).toBe(303);
    expect(existsSync(join(WRITING_ROOT, "escape.md"))).toBe(false);
    expect(existsSync(join(WRITING_ROOT, "drafts", "escape.md"))).toBe(false);
  });
});

test.describe("the projects screen", () => {
  test("renders inside the frame with the sync form built from the displayed target", async ({
    page,
  }) => {
    const res = await page.goto("/projects");
    expect(res?.status()).toBe(200);
    await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible();
    await expect(
      page
        .getByRole("button", { name: "Sync public repositories" })
        .or(page.getByRole("alert").filter({ hasText: "database" })),
    ).toBeVisible();
  });

  for (const path of ["/projects/sync", "/projects/curate"]) {
    test(`${path} refuses a stale or missing displayed target`, async ({ request }) => {
      const origin = { Origin: "http://admin.localhost:4100" };
      const stale = await request.post(path, {
        headers: origin,
        form: { displayedTarget: "prod", login: "fixture-owner", id: "1" },
      });
      expect(stale.status()).toBe(409);
      const missing = await request.post(path, {
        headers: origin,
        form: { login: "fixture-owner", id: "1" },
      });
      expect(missing.status()).toBe(400);
      const foreign = await request.post(path, {
        headers: { Origin: "http://evil.example" },
        form: { displayedTarget: "local", login: "fixture-owner", id: "1" },
      });
      expect(foreign.status()).toBe(403);
    });
  }
});

test.describe("health and the deploy trigger", () => {
  const origin = { Origin: "http://admin.localhost:4100" };
  let hook: Server;
  let hookCalls = 0;
  let hookStatus = 200;
  let connection: Connection;
  let projectId = 0;
  let baseline = 0;

  const maxAuditId = async () => {
    const rows = await connection.sql<{ id: number }[]>`
      select coalesce(max(id), 0)::int as id from audit_events where action = 'deploy.hook'`;
    return rows[0]?.id ?? 0;
  };

  test.beforeAll(async () => {
    hook = createServer((_req, res) => {
      hookCalls += 1;
      res.statusCode = hookStatus;
      res.end("{}");
    });
    await new Promise<void>((done) => hook.listen(HOOK_PORT, "127.0.0.1", done));
    connection = connectDb("owner_admin", { DATABASE_URL_OWNER_ADMIN: LOCAL_DB_URL });
    const rows = await connection.sql<{ id: number }[]>`
      insert into projects (slug, hidden) values ('health-fixture', false)
      on conflict (slug) do update set hidden = false returning id`;
    projectId = rows[0]?.id ?? 0;
    baseline = await maxAuditId();
  });

  test.afterAll(async () => {
    await new Promise((done) => hook.close(done));
    await connection.sql`delete from projects where slug = 'health-fixture'`;
    await connection.close();
  });

  test.beforeEach(async () => {
    hookCalls = 0;
    hookStatus = 200;
    baseline = await maxAuditId();
  });

  const save = (request: APIRequestContext, target: string, position: number) =>
    request.post("/projects/curate", {
      headers: origin,
      maxRedirects: 0,
      form: {
        displayedTarget: target,
        id: String(projectId),
        slug: "health-fixture",
        position: String(position),
      },
    });

  const lastDeploy = async () => {
    const rows = await connection.sql<{ detail: { ok: boolean } }[]>`
      select detail from audit_events where action = 'deploy.hook' and id > ${baseline} order by id desc limit 1`;
    return rows[0]?.detail;
  };

  test("a save on the local target never calls the hook", async ({ request }) => {
    const res = await save(request, "local", 1);
    expect(res.status()).toBe(303);
    await new Promise((done) => setTimeout(done, 1200));
    expect(hookCalls).toBe(0);
    expect(await lastDeploy()).toBeUndefined();
  });

  test("the health page shows every signal and never the hook address", async ({ page }) => {
    await page.goto("/health");
    await expect(page.getByRole("heading", { name: "Health", level: 1 })).toBeVisible();
    for (const key of ["sync", "pins", "search", "backup", "budget", "deploy"]) {
      await expect(page.locator(`[data-key="${key}"]`)).toBeVisible();
    }
    await expect(page.locator('[data-key="search"]')).toContainText("not built");
    await expect(page.locator('[data-key="budget"]')).toContainText("not built");
    expect(await page.content()).not.toContain(`${HOOK_PORT}`);
  });

  test.describe("a GitHub sync", () => {
    const FIXTURE_LOGIN = "sync-fixture-owner";
    let github: Server;

    test.beforeAll(async () => {
      github = createServer((req, res) => {
        if (req.url?.startsWith(`/users/${FIXTURE_LOGIN}/repos`)) {
          res.setHeader("Content-Type", "application/json");
          res.end(
            JSON.stringify([
              {
                id: 880001,
                name: "sync-fixture-repo",
                full_name: `${FIXTURE_LOGIN}/sync-fixture-repo`,
                private: false,
                visibility: "public",
                owner: { login: FIXTURE_LOGIN, id: 880000 },
                html_url: `https://github.com/${FIXTURE_LOGIN}/sync-fixture-repo`,
                description: "A synthetic repository",
                language: "TypeScript",
                fork: false,
                archived: false,
                topics: [],
              },
            ]),
          );
          return;
        }
        res.statusCode = 404;
        res.end("{}");
      });
      await new Promise<void>((done) => github.listen(GITHUB_PORT, "127.0.0.1", done));
    });

    test.afterAll(async () => {
      const { sql } = connection;
      await sql`delete from projects where repository_id in
        (select id from repositories where full_name like ${`${FIXTURE_LOGIN}/%`})`;
      await sql`delete from repositories where full_name like ${`${FIXTURE_LOGIN}/%`}`;
      await new Promise((done) => github.close(done));
    });

    const sync = (request: APIRequestContext, target: string, login: string) =>
      request.post("/projects/sync", {
        headers: origin,
        maxRedirects: 0,
        form: { displayedTarget: target, login },
      });

    const settle = () => new Promise((done) => setTimeout(done, 1500));

    test("a complete sync on the local target never calls the hook", async ({ request }) => {
      const done = await sync(request, "local", FIXTURE_LOGIN);
      expect(done.status()).toBe(303);
      expect(done.headers().location).toContain("Synced+1+repositories");
      await settle();
      expect(hookCalls).toBe(0);
    });
  });
});
