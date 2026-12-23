import assert from "node:assert/strict";
import { closeAll, connect } from "../packages/db/src/client";
import { diff } from "../packages/site/src/diff";
import { DEFAULT_FEATURES } from "../packages/site/src/features";
import { readLive } from "../packages/site/src/live";
import { release } from "../packages/site/src/release";
import { SITE_KEYS } from "../packages/site/src/settings";
import { readWorking } from "../packages/site/src/working";
import { createScratchDatabase, seedFixtureSite } from "./scratch-db";

/**
 * Builds the two databases the browser tests read: a release of the fixtures with the AI setting
 * on, and the same content released once more with search and chat switched off.
 */
export async function seedSearchE2E(): Promise<void> {
  for (const [name, on] of [
    ["search_e2e", true],
    ["search_e2e_off", false],
  ] as const) {
    const scratch = createScratchDatabase(name);
    await seedFixtureSite(scratch);
    const owner = connect("owner_admin", {
      DATABASE_URL_OWNER_ADMIN: scratch.urlFor("owner_admin"),
    });
    await owner.sql`update settings set value = 'true'::jsonb where key = 'ai_enabled'`;
    if (on) continue;
    const features = JSON.stringify({
      ...DEFAULT_FEATURES,
      unfinished: true,
      search: false,
      chat: false,
    });
    await owner.sql`update settings set value = ${features}::text::jsonb
      where key = ${SITE_KEYS.features}`;
    const working = await readWorking(owner);
    const changes = diff(working.snapshots, await readLive(owner), working.problems);
    const switched = await release(owner, changes, null);
    assert.ok(switched.ok, "the switched off release was refused");
  }
  await closeAll();
}

if (import.meta.main) {
  await seedSearchE2E();
}
