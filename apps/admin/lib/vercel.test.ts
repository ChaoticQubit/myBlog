import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FAKE_TOKEN, fakeVercel } from "../e2e/fake-vercel.ts";
import { connectionStore, testKey } from "./connections.ts";
import { lastBuild, REBUILD_DEADLINE_MS, rebuildSite, vercelRoutes } from "./vercel.ts";
import { vercelBase } from "./vercel-api.ts";

const ANTHROPIC = "anthropic-key-0123456789";
const GITHUB = "github-token-0123456789";
const PASSWORD = "reader-password-1";
const DOTENV = [
  `PROD_WEB_READER_URL=postgres://web_reader.ref:${PASSWORD}@pooler.example.com:6543/postgres`,
  "PROD_EMBED_URL=https://ref.example.com/functions/v1/embed",
  "PROD_EMBED_SECRET=embed-secret-0123456789",
  "OWNER_ADMIN_PASSWORD=owner-password-0123",
].join("\n");
const SENDS = [
  "MYBLOG_SITE",
  "DATABASE_URL_WEB_READER",
  "EMBED_URL",
  "EMBED_SECRET",
  "ANTHROPIC_API_KEY",
];

type Item = { name: string; status: string };
type Answer = {
  status: string;
  value: {
    items: Item[];
    projects: { name: string; team: string | null }[];
  };
  problems: { reason: string }[];
};

let fake: ReturnType<typeof fakeVercel>;
let root = "";
let env: Record<string, string> = {};
const logged: string[] = [];
const said = console.error;

beforeEach(async () => {
  fake = fakeVercel();
  root = await mkdtemp(join(tmpdir(), "vercel-"));
  await mkdir(join(root, "secrets"));
  await writeFile(join(root, ".env"), DOTENV);
  env = {
    ADMIN_CONTENT_ROOT: root,
    ADMIN_DEPLOY_ALLOW_LOOPBACK: "1",
    ADMIN_VERCEL_API_BASE: await fake.start(),
  };
  logged.length = 0;
  console.error = (...parts: unknown[]) => void logged.push(parts.join(" "));
});
afterEach(async () => {
  console.error = said;
  await fake.stop();
  await rm(root, { recursive: true, force: true });
});

const file = () => join(root, "secrets/connections.json");
let asked = 0;
async function call(route: keyof ReturnType<typeof vercelRoutes>, value: unknown = {}) {
  asked += 1;
  const response = await vercelRoutes({ env })[route](
    new Request("http://admin.localhost/settings/save/x", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ save: `save-${asked}-000000`, version: null, value }),
    }),
  );
  const text = await response.text();
  return { text, answer: JSON.parse(text) as Answer };
}

const personal = { projectId: "prj_personal", teamId: null as string | null };
const team = { projectId: "prj_team", teamId: "team_sample" as string | null };

async function connected(project = personal) {
  const store = connectionStore(file());
  await store.save("vercel", FAKE_TOKEN);
  await store.save("anthropic", ANTHROPIC);
  await store.save("github", GITHUB);
  expect((await call("vercel-choose", project)).answer.status).toBe("saved");
}

const names = (items: Item[], status: string) =>
  items.filter((item) => item.status === status).map((item) => item.name);
const held = () => fake.state.variables.get("prj_personal") ?? [];

describe("the address", () => {
  test("is Vercel's, and only a loopback test stack may replace it", () => {
    expect(vercelBase({})).toBe("https://api.vercel.com");
    expect(vercelBase({ ADMIN_VERCEL_API_BASE: "http://127.0.0.1:1" })).toBe(
      "https://api.vercel.com",
    );
    for (const raw of ["http://example.com", "https://evil.example.com", "http://10.0.0.1"]) {
      const asking = { ADMIN_DEPLOY_ALLOW_LOOPBACK: "1", ADMIN_VERCEL_API_BASE: raw };
      expect(vercelBase(asking)).toBe("https://api.vercel.com");
    }
    expect(vercelBase(env)).toBe(env.ADMIN_VERCEL_API_BASE as string);
  });

  test("the key test goes to the same place", async () => {
    expect(await testKey("vercel", FAKE_TOKEN, { env })).toBe("works");
    expect(fake.state.requests.map((request) => request.path)).toEqual(["/v2/user"]);
  });
});

describe("picking the project", () => {
  test("lists personal and team projects across pages", async () => {
    await connectionStore(file()).save("vercel", FAKE_TOKEN);
    const { answer } = await call("vercel-projects");
    expect(answer.value.projects.map((p) => [p.name, p.team])).toEqual([
      ["sample-site", null],
      ["no-repository", null],
      ["team-site", "Sample team"],
    ]);
  });

  test("keeps the choice beside the token, and only one the token lists", async () => {
    await connected(team);
    expect(await readFile(file(), "utf8")).toContain('"team-site"');
    const wrong = await call("vercel-choose", { projectId: "prj_team", teamId: null });
    expect(wrong.answer.status).toBe("invalid");
    await connectionStore(file()).save("vercel", `${FAKE_TOKEN}x`);
    expect(await readFile(file(), "utf8")).not.toContain("team-site");
  });

  test("a token Vercel refuses is said so, without the token", async () => {
    await connectionStore(file()).save("vercel", "wrong-token-0123456789");
    const { text, answer } = await call("vercel-projects");
    expect(answer.problems[0]?.reason).toBe("Vercel refused the access token.");
    expect(text).not.toContain("wrong-token");
  });
});

describe("sending the keys", () => {
  test("the plan names what will go, with no value, and sends nothing", async () => {
    await connected();
    const { text, answer } = await call("vercel-plan");
    expect(names(answer.value.items, "send")).toEqual(SENDS);
    expect(names(answer.value.items, "absent")).toContain("PERSONA_MODEL");
    for (const secret of [ANTHROPIC, PASSWORD, "embed-secret", FAKE_TOKEN, GITHUB]) {
      expect(text).not.toContain(secret);
    }
    expect(fake.writes()).toEqual([]);
  });

  test("secrets go as sensitive, for production only, one upsert each", async () => {
    await connected();
    const { answer } = await call("vercel-send", { names: SENDS });
    expect(names(answer.value.items, "sent")).toEqual(SENDS);
    expect(held().map((v) => [v.key, v.type, v.target.join()])).toEqual([
      ["MYBLOG_SITE", "encrypted", "production"],
      ["DATABASE_URL_WEB_READER", "sensitive", "production"],
      ["EMBED_URL", "encrypted", "production"],
      ["EMBED_SECRET", "sensitive", "production"],
      ["ANTHROPIC_API_KEY", "sensitive", "production"],
    ]);
    for (const { path } of fake.writes()) {
      expect(path).toBe("/v10/projects/prj_personal/env?upsert=true");
    }
    const everything = JSON.stringify(fake.writes().map((request) => request.body));
    for (const never of [FAKE_TOKEN, GITHUB, "owner-password"]) {
      expect(everything).not.toContain(never);
    }
  });

  test("only the names that were shown are sent", async () => {
    await connected();
    await call("vercel-send", { names: ["MYBLOG_SITE"] });
    expect(fake.writes()).toHaveLength(1);
  });

  test("a second send changes nothing", async () => {
    await connected();
    await call("vercel-send", { names: SENDS });
    const before = fake.writes().length;
    const plan = await call("vercel-plan");
    expect(names(plan.answer.value.items, "same")).toEqual(SENDS);
    const again = await call("vercel-send", { names: SENDS });
    expect(names(again.answer.value.items, "same")).toEqual(SENDS);
    expect(fake.writes()).toHaveLength(before);
  });

  test("a changed value, or one changed in Vercel, is sent again", async () => {
    await connected();
    await call("vercel-send", { names: SENDS });
    await connectionStore(file()).save("anthropic", `${ANTHROPIC}new`);
    const embed = held().find((v) => v.key === "EMBED_URL");
    if (embed) embed.updatedAt += 5;
    const plan = await call("vercel-plan");
    expect(names(plan.answer.value.items, "send")).toEqual(["EMBED_URL", "ANTHROPIC_API_KEY"]);
  });

  test("a half-finished send names what went and what did not, and can be run again", async () => {
    await connected();
    fake.state.refuse.add("EMBED_SECRET");
    const first = await call("vercel-send", { names: SENDS });
    expect(names(first.answer.value.items, "failed")).toEqual(["EMBED_SECRET"]);
    expect(names(first.answer.value.items, "sent")).toHaveLength(SENDS.length - 1);
    expect(first.text).not.toContain("embed-secret");
    expect(logged.join()).not.toContain("embed-secret");
    fake.state.refuse.clear();
    const second = await call("vercel-send", { names: SENDS });
    expect(names(second.answer.value.items, "sent")).toEqual(["EMBED_SECRET"]);
  });

  test("a variable Vercel shares with preview builds is left alone", async () => {
    await connected();
    const shared = { id: "env_shared", key: "EMBED_URL", value: "x", type: "encrypted" };
    fake.state.variables.set("prj_personal", [
      { ...shared, target: ["production", "preview"], updatedAt: 1 },
    ]);
    const { answer } = await call("vercel-plan");
    expect(names(answer.value.items, "blocked")).toEqual(["EMBED_URL"]);
  });

  test("a database address that is not the reader's is never sent", async () => {
    const owner = "postgres://owner_admin:pw-0123456789@pooler.example.com/postgres";
    await writeFile(join(root, ".env"), `PROD_WEB_READER_URL=${owner}`);
    await connected();
    const { answer } = await call("vercel-send", { names: SENDS });
    expect(names(answer.value.items, "blocked")).toEqual(["DATABASE_URL_WEB_READER"]);
    expect(JSON.stringify(fake.writes())).not.toContain("owner_admin");
  });

  test("without a project nothing is asked of Vercel", async () => {
    await connectionStore(file()).save("vercel", FAKE_TOKEN);
    const { answer } = await call("vercel-send", { names: SENDS });
    expect(answer.status).toBe("invalid");
    expect(fake.state.requests).toEqual([]);
  });
});

describe("rebuilding", () => {
  test("asks for a production deployment of the project's own branch", async () => {
    await connected(team);
    expect(await rebuildSite(env)).toBe("requested");
    const [deploy] = fake.writes();
    expect(deploy?.path).toBe("/v13/deployments?teamId=team_sample&forceNew=1");
    expect(deploy?.body).toEqual({
      name: "team-site",
      project: "prj_team",
      target: "production",
      gitSource: { type: "github", repoId: 4242, ref: "prod" },
    });
  });

  test("is not connected without a token or a project", async () => {
    expect(await rebuildSite(env)).toBe("not_connected");
    await connectionStore(file()).save("vercel", FAKE_TOKEN);
    expect(await rebuildSite(env)).toBe("not_connected");
  });

  test("answers failed, and never throws, when Vercel or the key file does", async () => {
    await connected();
    fake.state.deployStatus = 500;
    expect(await rebuildSite(env)).toBe("failed");
    const elsewhere = { ...env, ADMIN_VERCEL_API_BASE: "http://127.0.0.1:1" };
    expect(await rebuildSite(elsewhere)).toBe("failed");
    await writeFile(file(), "not json", { mode: 0o600 });
    expect(await rebuildSite(env)).toBe("failed");
  });

  test("gives up on a silent Vercel before the browser gives up on the release", async () => {
    await connected();
    fake.state.silent = true;
    const started = Date.now();
    expect(await rebuildSite(env, 200)).toBe("failed");
    expect(Date.now() - started).toBeLessThan(2000);
    const searchDeadline = 20_000;
    const browserLimit = 30_000;
    expect(searchDeadline + REBUILD_DEADLINE_MS).toBeLessThan(browserLimit - 2000);
  });

  test("no address it calls holds a key or a value", async () => {
    await connected();
    await call("vercel-send", { names: SENDS });
    await rebuildSite(env);
    await lastBuild(env);
    const addresses = fake.state.requests.map((request) => request.path).join();
    for (const secret of [FAKE_TOKEN, ANTHROPIC, PASSWORD, "embed-secret", GITHUB]) {
      expect(addresses).not.toContain(secret);
    }
  });

  test("a project with no repository cannot be rebuilt from here", async () => {
    await connected({ projectId: "prj_loose", teamId: null });
    expect(await rebuildSite(env)).toBe("failed");
    expect(fake.writes()).toEqual([]);
  });

  test("the last build is told with its state and time", async () => {
    await connected();
    const now = new Date("2026-01-02T12:00:00Z");
    const at = now.getTime() - 3 * 3_600_000;
    const build = async () => (await lastBuild(env, now)).build;
    expect(await lastBuild(env, now)).toEqual({ project: "sample-site", build: "None yet" });
    fake.state.deployments = [{ state: "READY", created: at, buildingAt: at, ready: at + 134_000 }];
    expect(await build()).toBe("Ready in 2 min 14 s, 3 hours ago");
    fake.state.deployments = [{ state: "ERROR", created: at }];
    expect(await build()).toBe("Failed, 3 hours ago");
    fake.state.deployments = [{ state: "BUILDING", created: now.getTime() }];
    expect(await build()).toBe("Building, just now");
  });
});
