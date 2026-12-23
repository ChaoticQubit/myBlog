import { afterAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { databaseDeps, searchResponse } from "../apps/web/lib/search-api";
import { closeAll, connect } from "../packages/db/src/client";
import { noLocalDatabase } from "./live-seed";
import { seedPreview } from "./seed-preview";

const skipReason = await noLocalDatabase();
if (skipReason !== "" && process.env.REQUIRE_DB === "1") {
  throw new Error(`seed-preview.db.test.ts: ${skipReason}`);
}

describe.skipIf(skipReason !== "")("the sample preview's database", () => {
  afterAll(closeAll);

  test("holds one released sample site that search reads, and a second run starts it afresh", async () => {
    const env = { ...process.env, EMBED_URL: "", EMBED_SECRET: "" };
    const name = `preview_${randomBytes(6).toString("hex")}`;
    const first = await seedPreview(name, env);
    expect(new URL(first.urlFor()).pathname).toBe(`/${name}`);
    const again = await seedPreview(name, env);
    const owner = connect("owner_admin", {
      DATABASE_URL_OWNER_ADMIN: again.urlFor("owner_admin"),
    });
    const [count] = await owner.sql`select count(*)::int as releases from releases`;
    expect(count?.releases).toBe(1);

    const { query } = databaseDeps({ DATABASE_URL_WEB_READER: again.urlFor("web_reader") });
    const answer = await searchResponse(new URL("http://site.example/api/search?q=sample"), {
      embed: async () => null,
      query,
    });
    expect(answer.status).toBe(200);
    expect(((await answer.json()) as { results: unknown[] }).results.length).toBeGreaterThan(0);
    await closeAll();
    again.drop();
  }, 60_000);
});
