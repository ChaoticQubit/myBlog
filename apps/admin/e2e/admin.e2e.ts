import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { type Connection, connect as connectDb } from "@myblog/db/client";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import {
  ADMIN_KEY,
  GITHUB_PORT,
  HOOK_PORT,
  LOCAL_DB_URL,
  PIN_PORT,
  PROD_DB_URL,
  TARGET_FILE,
  WRITING_ROOT,
} from "../playwright.config.ts";

test.beforeEach(() => {
  writeFileSync(TARGET_FILE, "local\n");
});

test.afterAll(() => {
  rmSync(TARGET_FILE, { force: true });
});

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

test("the index links every section and a built one opens", async ({ page }) => {
  await page.goto("/");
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
    await expect(page.getByRole("main").getByRole("link", { name: label })).toBeVisible();
  }
  await page.goto("/persona");
  await expect(page.getByRole("heading", { name: "Persona", level: 1 })).toBeVisible();
  expect((await page.request.get("/nope")).status()).toBe(404);
});

test("the PRODUCTION banner shows only in prod mode", async ({ page }) => {
  await page.goto("/writing");
  await expect(page.getByRole("status")).toHaveCount(0);

  await page.getByRole("button", { name: "Switch to prod" }).click();
  await expect(page.getByRole("status")).toContainText("PRODUCTION");
  await page.goto("/health");
  await expect(page.getByRole("status")).toContainText("PRODUCTION");

  for (const theme of ["dark", "light"]) {
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
    }, theme);
    await expect(page.getByRole("status")).toBeInViewport();
    const colors = await page.getByRole("status").evaluate((el) => ({
      bg: getComputedStyle(el).backgroundColor,
      fg: getComputedStyle(el).color,
    }));
    expect(colors).toEqual({ bg: "rgb(176, 0, 32)", fg: "rgb(255, 255, 255)" });
  }

  await page.getByRole("button", { name: "Switch to local" }).click();
  await expect(page.getByRole("status")).toHaveCount(0);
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
  expect(await rawRequest("admin.localhost:4100", "POST", "/connection", { Origin: "null" })).toBe(
    403,
  );
});

test.describe("a plain form POST without JavaScript", () => {
  test.use({ javaScriptEnabled: false });
  for (const origin of ["http://admin.localhost:4100"]) {
    test(`switches the target from ${origin}`, async ({ page }) => {
      await page.goto(`${origin}/writing`);
      await page.getByRole("button", { name: "Switch to prod" }).click();
      await expect(page.getByRole("status")).toContainText("PRODUCTION");
      expect(page.url()).toBe(`${origin}/writing`);
      expect(readFileSync(TARGET_FILE, "utf8").trim()).toBe("prod");
      await page.getByRole("button", { name: "Switch to local" }).click();
      await expect(page.getByRole("status")).toHaveCount(0);
      expect(readFileSync(TARGET_FILE, "utf8").trim()).toBe("local");
    });
  }
});

test("a tab opened on local shows the banner after the target flips and it navigates client-side", async ({
  context,
}) => {
  const tabA = await context.newPage();
  const tabB = await context.newPage();
  await tabA.goto("/");
  await expect(tabA.getByRole("status")).toHaveCount(0);
  await tabA.evaluate(() => {
    (window as unknown as { marker: number }).marker = 1;
  });

  await tabB.goto("/");
  await tabB.getByRole("button", { name: "Switch to prod" }).click();
  await expect(tabB.getByRole("status")).toContainText("PRODUCTION");

  await tabA.getByRole("main").getByRole("link", { name: "Writing" }).click();
  await expect(tabA.getByRole("heading", { name: "Writing" })).toBeVisible();
  expect(await tabA.evaluate(() => (window as unknown as { marker?: number }).marker)).toBe(1);
  await expect(tabA.getByRole("status")).toContainText("PRODUCTION");
  await expect(tabA.getByText("Target: prod")).toBeVisible();
  await expect(tabA.getByRole("button", { name: "Switch to local" })).toBeVisible();
});

test("a stale tab's write is refused with 409 and the target stays put", async ({
  context,
  request,
}) => {
  const tabA = await context.newPage();
  const tabB = await context.newPage();
  await tabA.goto("/");
  await tabB.goto("/");
  await tabB.getByRole("button", { name: "Switch to prod" }).click();
  await expect(tabB.getByRole("status")).toContainText("PRODUCTION");

  const stale = await request.post("/connection", {
    headers: { Origin: "http://admin.localhost:4100" },
    form: { target: "local", displayedTarget: "local" },
  });
  expect(stale.status()).toBe(409);
  expect(readFileSync(TARGET_FILE, "utf8").trim()).toBe("prod");

  const missing = await request.post("/connection", {
    headers: { Origin: "http://admin.localhost:4100" },
    form: { target: "local" },
  });
  expect(missing.status()).toBe(400);

  const [response] = await Promise.all([
    tabA.waitForResponse((r) => r.url().endsWith("/connection")),
    tabA.getByRole("button", { name: "Switch to prod" }).click(),
  ]);
  expect(response.status()).toBe(409);
  expect(readFileSync(TARGET_FILE, "utf8").trim()).toBe("prod");
});

test.describe("the access key", () => {
  const forged = { Origin: "http://admin.localhost:4100" };
  const host = "admin.localhost:4100";

  test("a request with forged Host and Origin but no cookie is refused", async () => {
    expect(await rawRequest(host, "GET", "/", forged, false)).toBe(403);
    expect(await rawRequest(host, "POST", "/connection", forged, false)).toBe(403);
    expect(readFileSync(TARGET_FILE, "utf8").trim()).toBe("local");
  });

  test("a wrong cookie is refused", async () => {
    expect(
      await rawRequest(
        host,
        "POST",
        "/connection",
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
    await expect(page.getByRole("heading", { name: "Admin" })).toBeVisible();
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

test.describe("an invalid target", () => {
  for (const bad of ["staging\n", "PROD\n", "local\nprod\n"]) {
    test(`${JSON.stringify(bad)} shows the error and a reset form instead of a 500`, async ({
      page,
      request,
    }) => {
      writeFileSync(TARGET_FILE, bad);
      const res = await page.goto("/writing");
      expect(res?.status()).toBe(200);
      await expect(page.getByRole("alert").filter({ hasText: "every write" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Writing" })).toHaveCount(0);
      const refused = await request.post("/connection", {
        headers: { Origin: "http://admin.localhost:4100" },
        form: { target: "prod", displayedTarget: "invalid" },
      });
      expect(refused.status()).toBe(400);
      expect(readFileSync(TARGET_FILE, "utf8")).toBe(bad);
      await page.getByRole("button", { name: "Reset to local" }).click();
      await expect(page.getByRole("alert").filter({ hasText: "every write" })).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Writing" })).toBeVisible();
      expect(readFileSync(TARGET_FILE, "utf8").trim()).toBe("local");
    });
  }
});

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
  test.skip(PROD_DB_URL === "", "needs the local stack and E2E_PROD_ADMIN_URL");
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

  test("a burst of saves on prod makes one call and records it", async ({ request }) => {
    writeFileSync(TARGET_FILE, "prod\n");
    for (const position of [2, 3, 4]) {
      expect((await save(request, "prod", position)).status()).toBe(303);
    }
    await expect.poll(() => hookCalls, { timeout: 5000 }).toBe(1);
    await new Promise((done) => setTimeout(done, 1200));
    expect(hookCalls).toBe(1);
    await expect.poll(lastDeploy, { timeout: 5000 }).toMatchObject({ ok: true });
  });

  test("a failing hook is recorded and shown on the health page", async ({ request, page }) => {
    writeFileSync(TARGET_FILE, "prod\n");
    hookStatus = 500;
    expect((await save(request, "prod", 5)).status()).toBe(303);
    await expect.poll(lastDeploy, { timeout: 5000 }).toMatchObject({ ok: false });
    await page.goto("/health");
    const row = page.locator('[data-key="deploy"]');
    await expect(row).toHaveAttribute("data-status", "error");
    await expect(row).toContainText("the hook answered 500");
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
    let prodConnection: Connection;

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
      prodConnection = connectDb("owner_admin", { DATABASE_URL_OWNER_ADMIN: PROD_DB_URL });
    });

    test.afterAll(async () => {
      for (const sql of [connection.sql, prodConnection.sql]) {
        await sql`delete from projects where repository_id in
          (select id from repositories where full_name like ${`${FIXTURE_LOGIN}/%`})`;
        await sql`delete from repositories where full_name like ${`${FIXTURE_LOGIN}/%`}`;
      }
      await prodConnection.close();
      await new Promise((done) => github.close(done));
    });

    const sync = (request: APIRequestContext, target: string, login: string) =>
      request.post("/projects/sync", {
        headers: origin,
        maxRedirects: 0,
        form: { displayedTarget: target, login },
      });

    const settle = () => new Promise((done) => setTimeout(done, 1500));

    test("a complete sync on prod makes one call and a failed one makes none", async ({
      request,
    }) => {
      writeFileSync(TARGET_FILE, "prod\n");
      const failed = await sync(request, "prod", "sync-missing-owner");
      expect(failed.status()).toBe(303);
      expect(failed.headers().location).toContain("Sync%20failed");
      await settle();
      expect(hookCalls).toBe(0);
      const done = await sync(request, "prod", FIXTURE_LOGIN);
      expect(done.status()).toBe(303);
      expect(done.headers().location).toContain("Synced%201%20repositories");
      await expect.poll(() => hookCalls, { timeout: 5000 }).toBe(1);
      await settle();
      expect(hookCalls).toBe(1);
    });

    test("a complete sync on the local target never calls the hook", async ({ request }) => {
      const done = await sync(request, "local", FIXTURE_LOGIN);
      expect(done.status()).toBe(303);
      expect(done.headers().location).toContain("Synced%201%20repositories");
      await settle();
      expect(hookCalls).toBe(0);
    });
  });
});
