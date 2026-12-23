import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ROLE_ENV } from "@myblog/db/client";
import { CERTIFICATE } from "../../web/lib/certificate.ts";
import { FAKE_CHAT_FLAG } from "../../web/lib/chat-api.ts";
import { CERTIFICATE_PATH, NEVER_SENT, PROVIDED_BY_HOST, SENT } from "./site-env.ts";

const ROOT = join(import.meta.dir, "../../..");
const BUILD_SCRIPTS = ["scripts/check-pins.ts", "scripts/scratch-db.ts"];
const SKIPPED = new Set(["node_modules", ".next", ".site", "e2e", "gates", "public"]);
const NOT_PART_OF_THE_SITE =
  /(\.test\.tsx?|playwright(\.gates)?\.config\.ts|drizzle\.config\.ts|\.d\.ts)$/;
const DYNAMIC: Readonly<Record<string, readonly string[]>> = {
  "packages/db/src/client.ts name": Object.values(ROLE_ENV),
  "apps/web/lib/chat-api.ts FAKE_CHAT_FLAG": [FAKE_CHAT_FLAG],
  "scripts/scratch-db.ts key": [
    "DATABASE_URL_LOCAL",
    "WEB_READER_PASSWORD",
    "INDEXER_PASSWORD",
    "OWNER_ADMIN_PASSWORD",
  ],
};

function sources(folder: string): string[] {
  return readdirSync(join(ROOT, folder), { withFileTypes: true }).flatMap((entry) => {
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) return SKIPPED.has(entry.name) ? [] : sources(path);
    return /\.(ts|tsx|mjs|js)$/.test(entry.name) && !NOT_PART_OF_THE_SITE.test(entry.name)
      ? [path]
      : [];
  });
}

/** Every workspace package the public site depends on, directly or through another. */
function packagesOfTheSite(folder = "apps/web", found = new Set<string>()): Set<string> {
  const manifest = JSON.parse(readFileSync(join(ROOT, folder, "package.json"), "utf8"));
  for (const name of Object.keys(manifest.dependencies ?? {})) {
    if (!name.startsWith("@myblog/")) continue;
    const next = `packages/${name.slice("@myblog/".length)}`;
    if (found.has(next) || !existsSync(join(ROOT, next))) continue;
    found.add(next);
    packagesOfTheSite(next, found);
  }
  return found;
}

/** The variable names one source file reads; a computed read this test cannot name throws. */
export function readsIn(text: string, file: string): string[] {
  const names = [...text.matchAll(/(?:\benv|\bprocess\.env)\??\.([A-Z][A-Z0-9_]*)/g)].map(
    (match) => match[1] as string,
  );
  for (const [, inside] of text.matchAll(/(?:\benv|\bprocess\.env)\??\.?\[([^\]\n]+)\]/g)) {
    const expression = (inside as string).trim();
    const literal = /^["']([A-Z][A-Z0-9_]*)["']$/.exec(expression)?.[1];
    const known = literal ? [literal] : DYNAMIC[`${file} ${expression}`];
    if (!known) throw new Error(`${file} reads env[${expression}], which this test cannot name`);
    names.push(...known);
  }
  for (const [, list] of text.matchAll(/\{([^{}]*)\}\s*=\s*(?:process\.)?env\b/g)) {
    names.push(
      ...(list as string)
        .split(",")
        .flatMap((part) => part.match(/^\s*[A-Z][A-Z0-9_]*/) ?? [])
        .map((n) => n.trim()),
    );
  }
  return names;
}

const read = new Set(
  [...sources("apps/web"), ...[...packagesOfTheSite()].flatMap(sources), ...BUILD_SCRIPTS].flatMap(
    (file) => readsIn(readFileSync(join(ROOT, file), "utf8"), file),
  ),
);
const listed = [
  ...SENT.map((entry) => entry.name),
  ...Object.keys(PROVIDED_BY_HOST),
  ...Object.keys(NEVER_SENT),
];

describe("the list of the public site's variables", () => {
  test("names every variable the site and its build read", () => {
    expect([...read].filter((name) => !listed.includes(name)).sort()).toEqual([]);
  });

  test("names nothing the site no longer reads", () => {
    expect(listed.filter((name) => !read.has(name)).sort()).toEqual([]);
  });

  test("lists each name once, with a reason", () => {
    expect(new Set(listed).size).toBe(listed.length);
    for (const entry of SENT) expect(entry.reason.length).toBeGreaterThan(10);
  });

  test("never sends a credential of another role or another service", () => {
    const sent = SENT.map((entry) => entry.name);
    for (const name of [ROLE_ENV.owner_admin, ROLE_ENV.indexer, "GITHUB_TOKEN"]) {
      expect(sent).not.toContain(name);
      expect(Object.keys(NEVER_SENT)).toContain(name);
    }
  });

  test("the admin sends the certificate path the build writes to", () => {
    expect(CERTIFICATE_PATH).toBe(CERTIFICATE);
  });

  test("a computed read nobody declared fails instead of being skipped", () => {
    expect(() => readsIn("env[name]", "packages/db/src/new.ts")).toThrow("cannot name");
    expect(() => readsIn("const x = env[other];", "a.ts")).toThrow("cannot name");
    expect(readsIn('process.env["ABC"]; env.DEF; const { GHI } = process.env;', "a.ts")).toEqual([
      "DEF",
      "ABC",
      "GHI",
    ]);
  });
});
