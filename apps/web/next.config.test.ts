import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_FEATURES, type Features } from "../../packages/site/src/features";
import { article, data, item, site, withdrawn } from "../../packages/site/src/pages/sample";
import { encodeSite, type SiteData } from "../../packages/site/src/site-data";

const APP = import.meta.dir;
const here = process.cwd();
const folders: string[] = [];

function inApp<T>(release: SiteData | undefined, work: (app: string) => T): T {
  const app = mkdtempSync(join(tmpdir(), "web-discovery-"));
  folders.push(app);
  if (release) {
    mkdirSync(join(app, ".site"));
    writeFileSync(join(app, ".site", "site.json"), encodeSite(release));
  }
  process.chdir(app);
  return work(app);
}

afterEach(() => process.chdir(here));
afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

const NOTHING: SiteData = { release: null, items: [], blobs: [] };
const hostile = (features: Features = { ...DEFAULT_FEATURES }) =>
  data(
    item("site", "site", {
      name: "Sam & <Sample>",
      origin: "https://a&b.example",
      language: "en",
      features,
      templateId: "margin-notes",
      accent: "#112233",
      colorMode: "dark",
      chatOpener: "Ask me",
    }),
    article("kept", { title: "</title><x>", previousSlugs: ["kept-before"] }),
    withdrawn("gone"),
  );

function config(release: SiteData | undefined, env: Record<string, string> = {}) {
  return inApp(release, (app) => {
    const script = `const { default: config } = await import(${JSON.stringify(join(APP, "next.config.ts"))});
      console.log(JSON.stringify({ env: config.env, alias: config.turbopack.resolveAlias, redirects: await config.redirects() }));`;
    const run = Bun.spawnSync(["bun", "-e", script], {
      cwd: app,
      env: { PATH: process.env.PATH ?? "", ...env },
    });
    expect(run.stderr.toString()).toBe("");
    return JSON.parse(run.stdout.toString());
  });
}

describe("next.config.ts", () => {
  test("takes redirects, withdrawn and searchable addresses and the template from the release", () => {
    expect(config(hostile())).toEqual({
      env: {
        MYBLOG_WITHDRAWN: '["/writing/gone"]',
        MYBLOG_SEARCHABLE: '{"essays":["kept"],"unfinished":[]}',
      },
      alias: { "@myblog/active-template": "@myblog/templates/margin-notes" },
      redirects: [
        { source: "/writing/kept-before", destination: "/writing/kept", permanent: true },
      ],
    });
  });

  test("lets MYBLOG_TEMPLATE win over the released template", () => {
    const released = data(site(), article("kept"));
    expect(config(released, { MYBLOG_TEMPLATE: "fixture" }).alias).toEqual({
      "@myblog/active-template": "@myblog/templates/fixture",
    });
  });

  test("is empty before the first release and where the step has not run", () => {
    for (const release of [NOTHING, undefined]) {
      expect(config(release)).toMatchObject({
        env: { MYBLOG_WITHDRAWN: "[]", MYBLOG_SEARCHABLE: '{"essays":[],"unfinished":[]}' },
        redirects: [],
      });
    }
  });
});
