import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { buildCustomRoute } from "next/dist/lib/build-custom-route";
import {
  API_POLICY,
  API_ROUTES,
  assertNoAdapter,
  assertOnlyCopy,
  assertPrerendered,
  configCspRules,
  inlineScriptHashes,
  PAGES_SOURCE,
  type PrerenderManifest,
  policy,
  type RoutesManifest,
  routeOf,
  verifyCsp,
  writeCsp,
} from "./csp-routes.ts";

const emptyDynamic: PrerenderManifest = {
  routes: { "/": {}, "/projects": {} },
  dynamicRoutes: { "/projects/[slug]": { fallback: false } },
};

describe("assertPrerendered", () => {
  test("accepts a dynamic route whose generateStaticParams returned nothing", () => {
    expect(() =>
      assertPrerendered(["/", "/projects", "/projects/[slug]"], ["/", "/projects"], emptyDynamic),
    ).not.toThrow();
  });

  test("accepts a dynamic route with prerendered items", () => {
    const manifest: PrerenderManifest = {
      routes: { "/": {}, "/projects/a": {} },
      dynamicRoutes: { "/projects/[slug]": { fallback: false } },
    };
    expect(() =>
      assertPrerendered(["/", "/projects/[slug]"], ["/", "/projects/a"], manifest),
    ).not.toThrow();
  });

  test("rejects a dynamic route that is rendered at request time", () => {
    const manifest: PrerenderManifest = { routes: { "/": {} }, dynamicRoutes: {} };
    expect(() => assertPrerendered(["/", "/projects/[slug]"], ["/"], manifest)).toThrow(
      /\/projects\/\[slug\] is not prerendered/,
    );
  });

  test("rejects a dynamic route that allows fallback rendering", () => {
    const manifest: PrerenderManifest = {
      routes: { "/": {} },
      dynamicRoutes: { "/projects/[slug]": { fallback: null } },
    };
    expect(() => assertPrerendered(["/", "/projects/[slug]"], ["/"], manifest)).toThrow(
      /not prerendered/,
    );
  });

  test("rejects a static page with no file", () => {
    const manifest: PrerenderManifest = { routes: { "/": {} }, dynamicRoutes: {} };
    expect(() => assertPrerendered(["/", "/projects"], ["/"], manifest)).toThrow(
      /\/projects is not prerendered/,
    );
  });

  test("rejects a route the manifest lists but whose file is missing", () => {
    const manifest: PrerenderManifest = {
      routes: { "/": {}, "/projects/a": {} },
      dynamicRoutes: { "/projects/[slug]": { fallback: false } },
    };
    expect(() => assertPrerendered(["/", "/projects/[slug]"], ["/"], manifest)).toThrow(
      /\/projects\/a is in the prerender manifest but has no file/,
    );
  });

  test("accepts an empty catch-all route", () => {
    const manifest: PrerenderManifest = {
      routes: { "/writing": {} },
      dynamicRoutes: { "/writing/by/[...filter]": { fallback: false } },
    };
    expect(() =>
      assertPrerendered(["/writing", "/writing/by/[...filter]"], ["/writing"], manifest),
    ).not.toThrow();
  });

  test("rejects a page that is rendered again at run time", () => {
    const manifest: PrerenderManifest = {
      routes: { "/": { initialRevalidateSeconds: 60 } },
      dynamicRoutes: {},
    };
    expect(() => assertPrerendered(["/"], ["/"], manifest)).toThrow(/is revalidated at run time/);
  });

  test("skips a route handler, which has no page and no data route", () => {
    const manifest: PrerenderManifest = {
      routes: {
        "/": { dataRoute: "/index.rsc" },
        "/sitemap.xml": { dataRoute: null },
        "/feed.xml": { dataRoute: null },
      },
      dynamicRoutes: {},
    };
    expect(() => assertPrerendered(["/"], ["/"], manifest)).not.toThrow();
  });

  test("still rejects a page route whose file is missing beside a route handler", () => {
    const manifest: PrerenderManifest = {
      routes: {
        "/": { dataRoute: "/index.rsc" },
        "/writing": { dataRoute: "/writing.rsc" },
        "/sitemap.xml": { dataRoute: null },
      },
      dynamicRoutes: {},
    };
    expect(() => assertPrerendered(["/"], ["/"], manifest)).toThrow(
      /\/writing is in the prerender manifest but has no file/,
    );
  });
});

const PAGE_HTML = `<!DOCTYPE html><html><head><script>var a = 1 < 2 && "</p>";</script><script src="/x.js"></script></head><body><p>ok</p></body></html>`;
const sha = (body: string) =>
  `'sha256-${createHash("sha256").update(body, "utf8").digest("base64")}'`;
const HASHES = {
  "/": [sha("home")],
  "/_not-found": [sha("missing")],
  "/writing/a": [sha("essay"), sha("home")],
};

function built(): RoutesManifest {
  const security = {
    source: "/:path*",
    headers: [{ key: "X-Content-Type-Options", value: "nosniff" }],
  };
  return {
    version: 3,
    caseSensitive: true,
    headers: [security, ...configCspRules()].map((rule) => buildCustomRoute("header", rule)),
    onMatchHeaders: [],
  };
}

function policiesFor(manifest: RoutesManifest, path: string): string[] {
  return manifest.headers
    .filter((rule) => new RegExp(rule.regex).test(path))
    .flatMap((rule) => rule.headers)
    .filter((header) => header.key === "Content-Security-Policy")
    .map((header) => header.value);
}

describe("the page policy", () => {
  test("lets a page frame the two video players and nothing else", () => {
    expect(policy([]).split("; ")).toContain(
      "frame-src https://www.youtube-nocookie.com https://player.vimeo.com",
    );
  });
});

describe("inlineScriptHashes", () => {
  test("hashes each inline script byte for byte and skips external ones", () => {
    expect(inlineScriptHashes("/a.html", PAGE_HTML)).toEqual([sha('var a = 1 < 2 && "</p>";')]);
  });

  test("accepts code samples and summaries that only mention blocked attributes", () => {
    const html = `<pre><code>&lt;p style=&quot;x&quot; onclick=&quot;y&quot;&gt;</code></pre><meta name="d" content="set onerror= or style=&quot;a&quot;">`;
    expect(() => inlineScriptHashes("/a.html", html)).not.toThrow();
  });

  test.each([
    ["<style>p{}</style>", /inline <style>/],
    ['<p STYLE="color:red">x</p>', /style attribute/],
    ["<img src=/a.png onerror=alert(1)>", /event handler/],
  ])("rejects %s", (html, message) => {
    expect(() => inlineScriptHashes("/a.html", html)).toThrow(message);
  });
});

describe("routeOf", () => {
  test("maps files to paths", () => {
    expect(routeOf("/index.html")).toBe("/");
    expect(routeOf("/writing/a.html")).toBe("/writing/a");
  });

  test("rejects a name that would change the meaning of a rule", () => {
    expect(() => routeOf("/a(b).html")).toThrow(/unsupported route name/);
  });
});

describe("the placeholder the config emits", () => {
  test("gives every non-API path one policy with no page hashes", () => {
    const manifest = built();
    for (const path of ["/", "/writing/a", "/nope", "/api/other"]) {
      expect(policiesFor(manifest, path)).toEqual([policy([])]);
    }
    for (const path of API_ROUTES) expect(policiesFor(manifest, path)).toEqual([API_POLICY]);
  });
});

describe("writeCsp", () => {
  test("gives each page its own policy and every other path the not-found one", () => {
    const manifest = writeCsp(built(), HASHES);
    expect(policiesFor(manifest, "/")).toEqual([policy(HASHES["/"])]);
    expect(policiesFor(manifest, "/writing/a")).toEqual([policy(HASHES["/writing/a"])]);
    for (const path of ["/nope", "/writing/A", "/writing/ab"]) {
      expect(policiesFor(manifest, path)).toEqual([policy(HASHES["/_not-found"])]);
    }
    for (const path of API_ROUTES) expect(policiesFor(manifest, path)).toEqual([API_POLICY]);
    expect(() => verifyCsp(manifest, HASHES)).not.toThrow();
  });

  test.each<[string, (manifest: RoutesManifest) => void, RegExp]>([
    ["another version", (m) => Object.assign(m, { version: 4 }), /routes manifest version/],
    ["no headers", (m) => Object.assign(m, { headers: undefined }), /has no headers/],
    ["case folding routes", (m) => Object.assign(m, { caseSensitive: false }), /case sensitive/],
    ["no placeholder", (m) => m.headers.pop(), /exactly one placeholder/],
    ["a changed placeholder", (m) => m.headers.at(-1)?.headers.pop(), /placeholder has changed/],
    ["a foreign regex", (m) => Object.assign(m.headers[0] ?? {}, { regex: "^/$" }), /regex/],
    [
      "a second page policy",
      (m) => m.headers[0]?.headers.push({ key: "content-security-policy", value: "x" }),
      /unexpected Content-Security-Policy/,
    ],
    [
      "an on-match policy",
      (m) =>
        m.onMatchHeaders?.push(
          buildCustomRoute("header", {
            source: "/x",
            headers: [{ key: "Content-Security-Policy", value: "x" }],
          }),
        ),
      /unexpected Content-Security-Policy/,
    ],
  ])("refuses %s", (_name, damage, message) => {
    const manifest = built();
    damage(manifest);
    expect(() => writeCsp(manifest, HASHES)).toThrow(message);
  });

  test.each(["/", "/_not-found"])("refuses hashes without %s", (route) => {
    const hashes: Record<string, string[]> = { ...HASHES };
    delete hashes[route];
    expect(() => writeCsp(built(), hashes)).toThrow(/was not prerendered/);
  });
});

describe("verifyCsp", () => {
  test("catches a page whose script changed after the headers were written", () => {
    const manifest = writeCsp(built(), HASHES);
    const changed = { ...HASHES, "/writing/a": [sha("tampered")] };
    expect(() => verifyCsp(manifest, changed)).toThrow(/\/writing\/a.*does not match its scripts/);
  });

  test("refuses a page with no rule of its own", () => {
    const manifest = writeCsp(built(), HASHES);
    const added = { ...HASHES, "/new": [sha("new")] };
    expect(() => verifyCsp(manifest, added)).toThrow(/\/new.*does not match its scripts/);
  });

  test("refuses a rule that matches no page", () => {
    const manifest = writeCsp(built(), HASHES);
    const { "/writing/a": _gone, ...left } = HASHES;
    expect(() => verifyCsp(manifest, left)).toThrow(/\/writing\/a matches no page/);
  });

  test("refuses a path with two policies or none", () => {
    const twice = writeCsp(built(), HASHES);
    twice.headers.push(...twice.headers.slice(-1));
    expect(() => verifyCsp(twice, HASHES)).toThrow(/2 policies/);
    const none = writeCsp(built(), HASHES);
    none.headers.pop();
    expect(() => verifyCsp(none, HASHES)).toThrow(/0 policies/);
  });

  test("refuses an API route whose policy was widened", () => {
    const manifest = writeCsp(built(), HASHES);
    const api = manifest.headers.find((rule) => rule.source === API_ROUTES[0]);
    Object.assign(api?.headers[0] ?? {}, { value: "default-src *" });
    expect(() => verifyCsp(manifest, HASHES)).toThrow(/API policy/);
  });

  test("refuses a manifest whose other paths lack the not-found policy", () => {
    const manifest = writeCsp(built(), HASHES);
    const { "/_not-found": _gone, ...left } = HASHES;
    expect(() => verifyCsp(manifest, left)).toThrow(/does not have the not-found policy/);
  });

  test("refuses a manifest that was never written", () => {
    expect(() => verifyCsp(built(), HASHES)).toThrow(/placeholder is still/);
  });
});

describe("assertOnlyCopy", () => {
  test("refuses a second file that carries the header rules", () => {
    expect(() => assertOnlyCopy([["other.json", `{"source":"${PAGES_SOURCE}"}`]])).toThrow(
      /other\.json also carries/,
    );
    expect(() => assertOnlyCopy([["other.json", "{}"]])).not.toThrow();
  });
});

describe("assertNoAdapter", () => {
  test("refuses a build that hands headers to an adapter before they are written", () => {
    expect(() => assertNoAdapter({ NEXT_ADAPTER_PATH: "/a.js" }, undefined)).toThrow(/adapter/);
    expect(() => assertNoAdapter({}, "/a.js")).toThrow(/adapter/);
    expect(() => assertNoAdapter({}, undefined)).not.toThrow();
  });
});

describe("csp-hashes.ts", () => {
  test("refuses an unknown mode", () => {
    const run = Bun.spawnSync([process.execPath, join(import.meta.dir, "csp-hashes.ts"), "nope"]);
    expect(run.exitCode).not.toBe(0);
    expect(run.stderr.toString()).toContain("usage: csp-hashes.ts write|verify");
  });
});
