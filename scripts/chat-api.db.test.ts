import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { chatResponse, databaseChat } from "../apps/web/lib/chat-api";
import { loadEssays } from "../packages/content/src/load";
import { loadUnfinished } from "../packages/content/src/unfinished";
import { type Connection, closeAll, connect } from "../packages/db/src/client";
import type { ChatInput, ChatProvider } from "../packages/persona/src/prompt";
import { connectionEnv, migrate, realRun } from "./db";
import { type Config, runReindex } from "./reindex";

const adminUrl = process.env.DATABASE_URL_LOCAL ?? "";
const embedUrl = process.env.EMBED_URL ?? "";
const embedSecret = process.env.EMBED_SECRET ?? "";
const passwords = {
  web_reader: process.env.WEB_READER_PASSWORD ?? "",
  indexer: process.env.INDEXER_PASSWORD ?? "",
  owner_admin: process.env.OWNER_ADMIN_PASSWORD ?? "",
};
const required = process.env.REQUIRE_DB === "1";
const repoRoot = join(import.meta.dir, "..");
const scratch = `chatapi_${randomBytes(6).toString("hex")}`;

function psql(statement: string): boolean {
  const result = realRun("psql", ["-X", "-At", "-v", "ON_ERROR_STOP=1", "-c", statement], {
    env: connectionEnv(adminUrl, "postgres"),
  });
  return result.status === 0;
}

async function reachable(): Promise<string> {
  if ([adminUrl, embedUrl, embedSecret, ...Object.values(passwords)].some((v) => v === "")) {
    return "the local stack variables are not set";
  }
  if (!psql("select 1")) return "database is not reachable";
  try {
    const res = await fetch(`${embedUrl}/embed`, {
      method: "POST",
      signal: AbortSignal.timeout(5000),
    });
    return res.status === 401 ? "" : `the embed function answered ${res.status}`;
  } catch (error) {
    return `the embed function is not reachable: ${(error as Error).message}`;
  }
}

const skipReason = await reachable();
if (skipReason !== "" && required) throw new Error(`chat-api.db.test.ts: ${skipReason}`);

function urlFor(user: string, password: string, database: string): string {
  const url = new URL(adminUrl);
  url.username = user;
  url.password = password;
  url.pathname = `/${database}`;
  return url.toString();
}

const SECRET = {
  private: "zqprivatesentinel",
  unapproved: "zqunapprovedsentinel",
  revoked: "zqrevokedsentinel",
  stale: "zqstalesentinel",
  expired: "zqexpiredsentinel",
};

describe.skipIf(skipReason !== "")("/api/chat against a reindexed index with facts", () => {
  let admin: Connection;
  let config: Config;
  let env: Record<string, string>;
  const priorContent = process.env.MYBLOG_CONTENT;
  const priorSalt = process.env.CHAT_VISITOR_SALT;

  const fact = async (label: string, body: string) => {
    const rows = await admin.sql<{ id: string }[]>`
      insert into persona_facts (label, body, audience, approved_at)
      values (${label}, ${body}, 'public', now() - interval '1 day') returning id`;
    return Number(rows[0]?.id);
  };
  const retrieved = async (question: string) => databaseChat(env).retrieve(question);
  const reindex = async () => runReindex(config, { root: repoRoot });
  const ask = (question: string, provider: ChatProvider) => {
    const { aiEnabled, takeBudget, ...chat } = databaseChat(env);
    return chatResponse(
      new Request("http://x.test/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.7" },
        body: JSON.stringify({ question }),
      }),
      { killed: false, provider, aiEnabled, takeBudget, chat, host: "x.test" },
    );
  };

  beforeAll(async () => {
    expect(psql(`create database ${scratch}`)).toBe(true);
    const base = new URL(adminUrl);
    migrate(
      {
        run: realRun,
        env: {
          DATABASE_URL_LOCAL: urlFor(
            decodeURIComponent(base.username),
            decodeURIComponent(base.password),
            scratch,
          ),
          WEB_READER_PASSWORD: passwords.web_reader,
          INDEXER_PASSWORD: passwords.indexer,
          OWNER_ADMIN_PASSWORD: passwords.owner_admin,
        },
        dotenv: () => ({}),
        now: () => new Date(),
        root: repoRoot,
        log: () => {},
      },
      "local",
      "packages/db/migrations",
    );
    config = {
      target: "local",
      indexerUrl: urlFor("indexer", passwords.indexer, scratch),
      readerUrl: urlFor("web_reader", passwords.web_reader, scratch),
      embedUrl,
      embedSecret,
      rootCert: "",
    };
    admin = connect("owner_admin", {
      DATABASE_URL_OWNER_ADMIN: urlFor("owner_admin", passwords.owner_admin, scratch),
    });
    const content = { MYBLOG_CONTENT: "fixtures" };
    env = {
      DATABASE_URL_WEB_READER: config.readerUrl,
      MYBLOG_SEARCHABLE: JSON.stringify({
        essays: loadEssays({ root: repoRoot, env: content }).published.map((e) => e.front.slug),
        unfinished: loadUnfinished({ root: repoRoot, env: content }).published.map(
          (e) => e.front.slug,
        ),
      }),
    };
    process.env.MYBLOG_CONTENT = "fixtures";
    process.env.CHAT_VISITOR_SALT = "db-test";
  }, 300_000);

  afterAll(async () => {
    if (priorContent === undefined) delete process.env.MYBLOG_CONTENT;
    else process.env.MYBLOG_CONTENT = priorContent;
    if (priorSalt === undefined) delete process.env.CHAT_VISITOR_SALT;
    else process.env.CHAT_VISITOR_SALT = priorSalt;
    await closeAll();
    psql(`drop database if exists ${scratch} with (force)`);
  });

  test("only eligible facts are indexed, as chat passages stamped with their generation", async () => {
    await fact("Sample approved note", "zephyrquill is a sample approved fact.");
    await admin.sql`insert into persona_facts (label, body, audience, approved_at)
      values ('Sample private', ${SECRET.private}, 'private', now())`;
    await admin.sql`insert into persona_facts (label, body, audience)
      values ('Sample unapproved', ${SECRET.unapproved}, 'public')`;
    await fact("Sample revoked", `${SECRET.revoked} zephyrquill`);
    await fact("Sample stale", `${SECRET.stale} zephyrquill`);
    await fact("Sample expiring", `${SECRET.expired} zephyrquill`);
    await reindex();
    const rows = await admin.sql<{ source_id: string; audience: string; generation: number }[]>`
      select source_id, audience, generation from search_passages where source_type = 'fact'
      order by source_id::int`;
    expect(rows.length).toBe(4);
    expect(rows.every((r) => r.audience === "chat" && r.generation === 1)).toBe(true);
    const text = await admin.sql<{ text: string }[]>`
      select text from search_passages where source_type = 'fact'`;
    const all = text.map((r) => r.text).join(" ");
    expect(all).not.toContain(SECRET.private);
    expect(all).not.toContain(SECRET.unapproved);
  }, 300_000);

  test("public search never returns a fact", async () => {
    const reader = connect("web_reader", env);
    const found = await reader.sql`select 1 from search_passages_query('zephyrquill', null, 20)`;
    expect(found.length).toBe(0);
  });

  test("chat retrieval drops a fact revoked, expired or changed after indexing", async () => {
    expect(new Set((await retrieved("zephyrquill")).map((r) => r.passageId)).size).toBe(4);
    await admin.sql`update persona_facts set revoked_at = now() where label = 'Sample revoked'`;
    await admin.sql`update persona_facts set generation = 2 where label = 'Sample stale'`;
    await admin.sql`update persona_facts set expires_at = now() - interval '1 second'
      where label = 'Sample expiring'`;
    const rows = await retrieved("zephyrquill");
    expect([...new Set(rows.map((r) => r.title))]).toEqual(["Sample approved note"]);
    expect(rows[0]).toMatchObject({ sourceType: "fact", generation: 1 });
  });

  test("the route sends only the eligible fact to the provider and answers from it", async () => {
    await admin.sql`update settings set value = 'true'::jsonb where key = 'ai_enabled'`;
    const seen: ChatInput[] = [];
    const provider: ChatProvider = {
      async answer(input) {
        seen.push(input);
        return { text: "It is a sample fact.", citations: [input.passages[0]?.id ?? "none"] };
      },
    };
    const res = await ask("What is zephyrquill?", provider);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ kind: "answer", citations: [{ label: "Sample approved note" }] });
    const payload = JSON.stringify(seen);
    for (const secret of Object.values(SECRET)) {
      expect(payload).not.toContain(secret);
      expect(JSON.stringify(body)).not.toContain(secret);
    }
  });

  test("the budget and the settings flag are enforced by the database", async () => {
    const provider: ChatProvider = { answer: async () => ({ text: "x", citations: [] }) };
    await admin.sql`update settings set value = '1'::jsonb where key = 'chat_budget_visitor_per_hour'`;
    expect((await ask("What is zephyrquill?", provider)).status).toBe(429);
    await admin.sql`update settings set value = 'false'::jsonb where key = 'ai_enabled'`;
    const res = await ask("What is zephyrquill?", provider);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "unavailable" });
  });
});
