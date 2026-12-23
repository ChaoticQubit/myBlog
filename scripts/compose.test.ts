import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { PREVIEW_DATABASE } from "./seed-preview";

type Service = {
  networks?: string[];
  profiles?: string[];
  ports?: string[];
  image?: string;
  environment?: Record<string, string>;
  command?: string[];
  tmpfs?: string[];
  volumes?: string[];
};
const compose = parse(readFileSync(join(import.meta.dir, "..", "docker-compose.yml"), "utf8")) as {
  services: Record<string, Service>;
};

describe("docker-compose.yml", () => {
  test("the admin service is in the admin profile and publishes only 127.0.0.1:4100:4100", () => {
    const admin = compose.services.admin;
    expect(admin?.profiles).toEqual(["admin"]);
    expect(admin?.ports).toEqual(["127.0.0.1:4100:4100"]);
  });
  test("only the backup service holds the database password the backup needs", () => {
    const backup = compose.services.backup;
    expect(backup?.profiles).toEqual(["admin"]);
    expect(backup?.ports).toBeUndefined();
    expect(backup?.networks).toBeUndefined();
    expect(Object.keys(backup?.environment ?? {})).toEqual([
      "DATABASE_URL_LOCAL",
      "MYBLOG_HOSTED_DIR",
    ]);
    expect(Object.keys(compose.services.admin?.environment ?? {})).not.toContain(
      "DATABASE_URL_LOCAL",
    );
  });

  test("no tool container can see the hosted database or is told to use it", () => {
    const told = Object.entries(compose.services)
      .filter(([, service]) => service.environment?.MYBLOG_HOSTED_DIR !== undefined)
      .map(([name]) => name);
    expect(told.sort()).toEqual(["admin", "backup"]);
    for (const name of ["dev", "web"]) {
      expect(compose.services[name]?.tmpfs).toContain("/work/secrets");
    }
  });

  test("the backup helper reads the keys and writes only the database's own folder", () => {
    const secrets = compose.services.backup?.volumes?.filter((held) => held.includes("secrets"));
    expect(secrets).toEqual([
      "./secrets:/work/secrets:ro",
      "./secrets/supabase:/work/secrets/supabase",
    ]);
  });

  test("the web service is in the preview profile and publishes only 127.0.0.1:3000:3000", () => {
    const web = compose.services.web;
    expect(web?.profiles).toEqual(["preview"]);
    expect(web?.ports).toEqual(["127.0.0.1:3000:3000"]);
  });
  test("scripts/preview.sh parses and refuses an unknown argument", () => {
    const script = join(import.meta.dir, "preview.sh");
    expect(Bun.spawnSync(["sh", "-n", script]).exitCode).toBe(0);
    const run = Bun.spawnSync(["sh", script, "--bogus"]);
    expect(run.exitCode).toBe(2);
    expect(run.stderr.toString()).toContain("usage:");
  });
  test("scripts/preview.sh migrates before it builds the site, and indexes no file", () => {
    const text = readFileSync(join(import.meta.dir, "preview.sh"), "utf8");
    const migrate = text.indexOf("bun run db:migrate");
    expect(migrate).toBeGreaterThan(-1);
    expect(text.indexOf("up -d --force-recreate --wait --wait-timeout 1200 web")).toBeGreaterThan(
      migrate,
    );
    expect(text).not.toContain("reindex");
  });
  test("scripts/preview.sh recreates the site and the admin so a rerun serves the current code", () => {
    const text = readFileSync(join(import.meta.dir, "preview.sh"), "utf8");
    expect(text).toMatch(/compose up -d --force-recreate --wait --wait-timeout 1200 web\n/);
    expect(text).toMatch(/compose up -d --force-recreate admin\n/);
  });
  test("scripts/preview.sh says which content the preview shows, next to the site address", () => {
    const text = readFileSync(join(import.meta.dir, "preview.sh"), "utf8");
    expect(text).toContain("sample data (fixtures)");
    expect(text).toContain("your content");
    expect(text).toContain("scripts/preview.sh --real");
    expect(text).toMatch(/echo "site: http:\/\/127\.0\.0\.1:3000"\necho "showing: \$shows"/);
  });
  test("the admin service learns which content the preview shows", () => {
    const admin = compose.services.admin;
    expect(admin?.environment?.MYBLOG_CONTENT).toBe(["$", "{MYBLOG_CONTENT:-}"].join(""));
  });
  test("the preview site can reach the embed function so search matches by meaning", () => {
    const web = compose.services.web;
    expect(web?.environment?.EMBED_URL).toBe("http://functions:9000");
    expect(web?.environment?.EMBED_SECRET).toBe(["$", "{EMBED_SECRET:-}"].join(""));
  });
  test("the preview site's build is told which source to read", () => {
    const web = compose.services.web;
    expect(web?.environment).not.toHaveProperty("MYBLOG_CONTENT");
    expect(web?.environment?.MYBLOG_SITE).toBe(["$", "{MYBLOG_SITE:-}"].join(""));
  });
  test("only a sample preview gives the site the credentials that make a sample database", () => {
    const environment = compose.services.web?.environment ?? {};
    for (const name of [
      "DATABASE_URL_LOCAL",
      "WEB_READER_PASSWORD",
      "INDEXER_PASSWORD",
      "OWNER_ADMIN_PASSWORD",
    ]) {
      expect(environment[name]).toStartWith(["$", "{MYBLOG_PREVIEW_FIXTURES:+"].join(""));
    }
  });
  test("a sample preview's pages, search and chat read the one sample database", () => {
    const web = compose.services.web;
    expect(web?.environment?.DATABASE_URL_WEB_READER).toEndWith(
      ["@db:5432/$", "{MYBLOG_PREVIEW_FIXTURES:-postgres}"].join(""),
    );
    const command = web?.command?.join(" ") ?? "";
    const seed = command.indexOf(
      'if [ -n "$$MYBLOG_PREVIEW_FIXTURES" ]; then bun scripts/seed-preview.ts; fi',
    );
    expect(seed).toBeGreaterThan(-1);
    expect(command.indexOf("@myblog/web build")).toBeGreaterThan(seed);
  });
  test("the preview server starts without the build's credentials", () => {
    const command = compose.services.web?.command?.join(" ") ?? "";
    expect(command).toContain(
      "exec env -u DATABASE_URL_LOCAL -u WEB_READER_PASSWORD -u INDEXER_PASSWORD -u OWNER_ADMIN_PASSWORD bun --bun next start",
    );
  });
  test("scripts/preview.sh builds sample data from fixtures and real data from the live release", () => {
    const text = readFileSync(join(import.meta.dir, "preview.sh"), "utf8");
    expect(text).toContain(`\nsample=${PREVIEW_DATABASE}\n`);
    expect(text).toMatch(/--real\)\n\s+content=\n\s+sample=\n/);
    expect(text).toContain("export MYBLOG_SITE=live MYBLOG_PREVIEW_FIXTURES=$sample");
  });
  test("every published port in the file is bound to 127.0.0.1", () => {
    for (const [name, service] of Object.entries(compose.services)) {
      for (const port of service.ports ?? []) {
        expect(port.startsWith("127.0.0.1:"), `${name}: ${port}`).toBe(true);
      }
    }
  });
});
