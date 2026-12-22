import assert from "node:assert/strict";
import { join } from "node:path";
import { projectRows } from "../fixtures/projects";
import { closeAll, connect } from "../packages/db/src/client";
import { EMBED_DIMENSIONS } from "../packages/search/src/embed";
import { runReindex } from "./reindex";
import { createScratchDatabase } from "./scratch-db";

export const SEARCH_E2E_DATABASE = "search_e2e";

const root = join(import.meta.dir, "..");

/**
 * Builds the database the search e2e reads: a fresh copy of the schema, the fixture projects
 * and an index of the fixture content. Vectors are a fixed fake, since the e2e runs without
 * the embed function and so answers in keyword mode.
 */
export async function seedSearchE2E(): Promise<void> {
  const scratch = createScratchDatabase(SEARCH_E2E_DATABASE);
  const owner = connect("owner_admin", { DATABASE_URL_OWNER_ADMIN: scratch.urlFor("owner_admin") });
  for (const row of projectRows) {
    if (row.hidden || row.withdrawn || row.observedVisibility !== "public") continue;
    const title = row.titleOverride ?? row.repositoryName ?? row.slug;
    await owner.sql`insert into projects (slug, title_override, summary_override, description, hidden)
      values (${row.slug}, ${title}, ${row.summary}, ${row.description}, false)`;
  }
  process.env.MYBLOG_CONTENT = "fixtures";
  const result = await runReindex(
    {
      target: "local",
      indexerUrl: scratch.urlFor("indexer"),
      readerUrl: scratch.urlFor("web_reader"),
      embedUrl: "",
      embedSecret: "",
      rootCert: "",
    },
    {
      root,
      embed: async (texts) => texts.map(() => new Array<number>(EMBED_DIMENSIONS).fill(0.05)),
    },
  );
  assert.ok(result.passages > 0, "the fixture index has passages");
  await closeAll();
}

if (import.meta.main) {
  await seedSearchE2E();
}
