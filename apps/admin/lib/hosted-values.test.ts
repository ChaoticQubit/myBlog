import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freshState, writeState } from "@myblog/db/hosted-state";
import { SUPABASE_ROOT_CA } from "@myblog/db/supabase-ca";
import { PLAIN } from "@myblog/ui/admin/VercelSetup";
import { SENT } from "./site-env.ts";
import { readSources, siteValues } from "./site-values.ts";

const REF = "abcdefghijklmnopqrst";
const HOST = "aws-0-eu-west-1.pooler.supabase.com";
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "values-"));
  mkdirSync(join(root, "secrets"));
  const hosted = {
    address: `postgresql://postgres.${REF}:root-password-here@${HOST}:5432/postgres`,
    webReader: "reader-password-made",
    indexer: "indexer-password-made",
    ownerAdmin: "owner-password-made",
    salt: "salt-made-for-this-site",
  };
  const file = JSON.stringify({ version: 1, services: {}, hosted });
  writeFileSync(join(root, "secrets", "connections.json"), file);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const sent = async () => {
  const values = siteValues(await readSources(root, {}, {}));
  return Object.fromEntries(
    values.map((each) => [each.name, each.state === "ready" ? each.value : null]),
  );
};

describe("the values a set up project gives the Vercel step", () => {
  test("are absent until the project is set up", async () => {
    expect((await sent()).DATABASE_URL_WEB_READER).toBeNull();
  });

  test("fill the address, salt and certificate with nobody editing .env", async () => {
    writeState(join(root, "secrets", "supabase"), { ...freshState(REF), setUp: true });
    expect(await sent()).toMatchObject({
      DATABASE_URL_WEB_READER: `postgres://web_reader.${REF}:reader-password-made@${HOST}:6543/postgres`,
      CHAT_VISITOR_SALT: "salt-made-for-this-site",
      DB_CA_PEM: SUPABASE_ROOT_CA,
      PGSSLROOTCERT: ".site/db-ca.crt",
    });
  });

  test("never include a password that stays on this computer", async () => {
    writeState(join(root, "secrets", "supabase"), { ...freshState(REF), setUp: true });
    const all = JSON.stringify(await sent());
    for (const secret of ["root-password", "owner-password", "indexer-password"]) {
      expect(all).not.toContain(secret);
    }
  });
});

describe("every variable the drawer lists", () => {
  test("has plain words", () => {
    expect(SENT.map((each) => each.name).filter((name) => !PLAIN[name])).toEqual([]);
  });
});
