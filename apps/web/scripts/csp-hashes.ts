import assert from "node:assert/strict";
import { readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  assertNoAdapter,
  assertOnlyCopy,
  assertPrerendered,
  type Hashes,
  inlineScriptHashes,
  type PrerenderManifest,
  type RoutesManifest,
  routeOf,
  verifyCsp,
  writeCsp,
} from "./csp-routes.ts";

const nextDir = join(process.cwd(), ".next");
const appDir = join(nextDir, "server", "app");
const routesFile = join(nextDir, "routes-manifest.json");

function json<T>(name: string): T {
  return JSON.parse(readFileSync(join(nextDir, name), "utf8")) as T;
}

function filesEndingIn(suffix: string, dir: string, skip: string, prefix = ""): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const rel = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      return rel === skip ? [] : filesEndingIn(suffix, join(dir, entry.name), skip, rel);
    }
    return entry.name.endsWith(suffix) ? [rel] : [];
  });
}

/**
 * Hashes the inline scripts of every page in the finished build, the files
 * that ship, after checking that no page is left to be rendered at run time.
 */
function collect(): Hashes {
  const pages = Object.keys(json<Record<string, string>>("app-path-routes-manifest.json"))
    .filter((key) => key.endsWith("/page"))
    .map((key) => key.slice(0, -"/page".length) || "/");
  const files = filesEndingIn(".html", appDir, "").filter((file) => file !== "/_global-error.html");
  const found: Hashes = {};
  for (const file of files) {
    found[routeOf(file)] = inlineScriptHashes(file, readFileSync(join(appDir, file), "utf8"));
  }
  assertPrerendered(pages, Object.keys(found), json<PrerenderManifest>("prerender-manifest.json"));
  return Object.fromEntries(Object.entries(found).sort(([a], [b]) => a.localeCompare(b)));
}

const mode = process.argv[2];
assert.ok(mode === "write" || mode === "verify", "usage: csp-hashes.ts write|verify");
const hashes = collect();
if (mode === "write") {
  const server = json<{ config: { adapterPath?: string } }>("required-server-files.json");
  assertNoAdapter(process.env, server.config.adapterPath);
  const manifest = writeCsp(json<RoutesManifest>("routes-manifest.json"), hashes);
  writeFileSync(`${routesFile}.tmp`, JSON.stringify(manifest));
  renameSync(`${routesFile}.tmp`, routesFile);
  console.log(`csp-hashes: wrote ${Object.keys(hashes).length} routes`);
} else {
  verifyCsp(json<RoutesManifest>("routes-manifest.json"), hashes);
  assertOnlyCopy(
    filesEndingIn(".json", nextDir, "/cache").map((file) => [
      file,
      readFileSync(join(nextDir, file), "utf8"),
    ]),
  );
  console.log(`csp-hashes: ${Object.keys(hashes).length} routes verified`);
}
