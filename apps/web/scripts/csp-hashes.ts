import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Hashes = Record<string, string[]>;

const root = process.cwd();
const appDir = join(root, ".next", "server", "app");
const hashFile = join(root, ".next", "cache", "csp-hashes.json");
const buildIdFile = join(root, ".next", "cache", "build-id");
const SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script>/g;
const SAFE_ROUTE = /^\/(?:[a-z0-9_-]+(?:\/[a-z0-9_-]+)*)?$/;

function htmlFiles(dir: string, prefix = ""): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const rel = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) return htmlFiles(join(dir, entry.name), rel);
    return entry.name.endsWith(".html") ? [rel] : [];
  });
}

/**
 * Maps a prerendered file such as "/writing/a.html" to its URL path.
 */
function routeOf(file: string): string {
  const route = file.slice(0, -".html".length).replace(/\/index$/, "") || "/";
  assert.match(route, SAFE_ROUTE, `unsupported route name ${route}`);
  return route;
}

/**
 * Returns the sha256 CSP source of every inline script in a page.
 * Fails on inline styles, style attributes and event handler attributes,
 * because the policy permits none of them.
 */
function inlineScriptHashes(file: string, html: string): string[] {
  assert.ok(!/<style\b/i.test(html), `${file}: inline <style> is blocked by style-src`);
  assert.ok(!/\sstyle="/i.test(html), `${file}: style attribute is blocked by style-src`);
  assert.ok(!/<[a-z][^>]*\son[a-z]+=/i.test(html), `${file}: event handler attribute found`);
  const hashes = new Set<string>();
  for (const match of html.matchAll(SCRIPT)) {
    if (/\ssrc=/.test(match[1] ?? "")) continue;
    const body = match[2] ?? "";
    hashes.add(`'sha256-${createHash("sha256").update(body, "utf8").digest("base64")}'`);
  }
  return [...hashes].sort();
}

/**
 * True when a page pattern such as "/writing/[slug]" has at least one
 * prerendered file, which generateStaticParams with dynamicParams=false
 * guarantees is the only way the pattern can be served.
 */
function dynamicCovered(page: string, routes: readonly string[]): boolean {
  const pattern = page
    .split("/")
    .map((part) => {
      if (/^\[\.\.\.[a-zA-Z]+\]$/.test(part)) return "[a-z0-9_/-]+";
      return /^\[[a-zA-Z]+\]$/.test(part) ? "[a-z0-9_-]+" : part;
    })
    .join("/");
  return routes.some((route) => new RegExp(`^${pattern}$`).test(route));
}

function collect(): Hashes {
  const routes = readFileSync(join(root, ".next", "app-path-routes-manifest.json"), "utf8");
  const pages = Object.keys(JSON.parse(routes) as Record<string, string>)
    .filter((key) => key.endsWith("/page"))
    .map((key) => key.slice(0, -"/page".length) || "/");
  const files = htmlFiles(appDir).filter((file) => file !== "/_global-error.html");
  const found: Hashes = {};
  for (const file of files) {
    found[routeOf(file)] = inlineScriptHashes(file, readFileSync(join(appDir, file), "utf8"));
  }
  for (const page of pages) {
    const dynamic = page.includes("[") && dynamicCovered(page, Object.keys(found));
    const known = page === "/_global-error" || page in found || dynamic;
    assert.ok(known, `${page} is not prerendered; its inline scripts cannot be hashed`);
  }
  return Object.fromEntries(Object.entries(found).sort(([a], [b]) => a.localeCompare(b)));
}

const mode = process.argv[2];
assert.ok(mode === "write" || mode === "verify", "usage: csp-hashes.ts write|verify");
const current = collect();
const serialized = `${JSON.stringify(current, null, 2)}\n`;
if (mode === "write") {
  mkdirSync(join(root, ".next", "cache"), { recursive: true });
  writeFileSync(hashFile, serialized);
  copyFileSync(join(root, ".next", "BUILD_ID"), buildIdFile);
  console.log(`csp-hashes: wrote ${Object.keys(current).length} routes`);
} else {
  assert.equal(
    readFileSync(hashFile, "utf8"),
    serialized,
    "inline script hashes changed between builds",
  );
  rmSync(buildIdFile, { force: true });
  console.log(`csp-hashes: ${Object.keys(current).length} routes verified`);
}
