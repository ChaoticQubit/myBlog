import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { type Connection, closeAll, connect, type Env } from "@myblog/db/client";
import { migrate, realRun } from "../../../scripts/db.ts";
import { budgetRow } from "./health.ts";

const adminUrl = process.env.DATABASE_URL_LOCAL ?? "";
const passwords = {
  web_reader: process.env.WEB_READER_PASSWORD ?? "",
  indexer: process.env.INDEXER_PASSWORD ?? "",
  owner_admin: process.env.OWNER_ADMIN_PASSWORD ?? "",
};
const required = process.env.REQUIRE_DB === "1";

function privileged(url: string): Connection {
  return connect("owner_admin", { DATABASE_URL_OWNER_ADMIN: url });
}

async function reachable(): Promise<string> {
  if (adminUrl === "") return "DATABASE_URL_LOCAL is not set";
  if (Object.values(passwords).some((p) => p === "")) return "role passwords are not set";
  const probe = privileged(adminUrl);
  try {
    await probe.sql`select 1`;
    return "";
  } catch (error) {
    return `database is not reachable: ${(error as Error).message}`;
  } finally {
    await probe.close();
  }
}

const skipReason = await reachable();
if (skipReason !== "") {
  const message = `health.test.ts database tests skipped: ${skipReason}`;
  if (required) throw new Error(message);
  console.warn(message);
}

const scratch = `hl_${randomBytes(6).toString("hex")}`;
const root = join(import.meta.dir, "../../..");

function urlFor(user: string, password: string, database: string): string {
  const url = new URL(adminUrl);
  url.username = user;
  url.password = password;
  url.pathname = `/${database}`;
  return url.toString();
}

let maintenance: Connection["sql"];
let superSql: Connection["sql"];
let admin: Connection;

describe.skipIf(skipReason !== "")("the chat budget row against the real database", () => {
  beforeAll(async () => {
    const superUser = decodeURIComponent(new URL(adminUrl).username);
    const superPass = decodeURIComponent(new URL(adminUrl).password);
    maintenance = privileged(adminUrl).sql;
    await maintenance.unsafe(`create database ${scratch}`);
    const scratchAdmin = urlFor(superUser, superPass, scratch);
    superSql = privileged(scratchAdmin).sql;
    migrate(
      {
        run: realRun,
        env: {
          DATABASE_URL_LOCAL: scratchAdmin,
          WEB_READER_PASSWORD: passwords.web_reader,
          INDEXER_PASSWORD: passwords.indexer,
          OWNER_ADMIN_PASSWORD: passwords.owner_admin,
        },
        dotenv: () => ({}),
        now: () => new Date(),
        root,
        log: () => {},
      },
      "local",
      "packages/db/migrations",
    );
    const env: Env = {
      DATABASE_URL_OWNER_ADMIN: urlFor("owner_admin", passwords.owner_admin, scratch),
    };
    admin = connect("owner_admin", env);
  }, 180_000);

  afterAll(async () => {
    await closeAll();
    const cleanup = privileged(adminUrl);
    await cleanup.sql.unsafe(`drop database if exists ${scratch} with (force)`);
    await cleanup.close();
  });

  beforeEach(async () => {
    await superSql`truncate chat_budget`;
  });

  test("counts only the global rows, never a visitor row", async () => {
    await superSql`insert into chat_budget (scope, window_start, requests) values
      ('global', now(), 5), ('visitor:abcdefgh1234', now(), 7)`;
    const row = await budgetRow(admin);
    expect(row.status).toBe("ok");
    expect(row.detail).toBe("5 requests in the last 24 hours");
  });

  test("a table holding only visitor rows is not built", async () => {
    await superSql`insert into chat_budget (scope, window_start, requests) values
      ('visitor:abcdefgh1234', now(), 7)`;
    expect((await budgetRow(admin)).status).toBe("not built");
  });

  test("an empty table is not built", async () => {
    expect((await budgetRow(admin)).status).toBe("not built");
  });
});
