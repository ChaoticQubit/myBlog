import { connect, type Env } from "../packages/db/src/client";
import { embedPassages } from "../packages/site/src/passage-store";
import { createScratchDatabase, type Scratch, seedFixtureSite } from "./scratch-db";

export const PREVIEW_DATABASE = "preview_fixtures";

/**
 * Makes the sample database `name` again: a release of `fixtures/` that the sample preview's pages,
 * search and chat all read. The owner's own database on the same server is not touched. Without
 * the embed function search still matches by word.
 */
export async function seedPreview(name: string, env: Env = process.env): Promise<Scratch> {
  const scratch = createScratchDatabase(name, env);
  await seedFixtureSite(scratch);
  const url = env.EMBED_URL ?? "";
  const secret = env.EMBED_SECRET ?? "";
  if (url === "" || secret === "") return scratch;
  const owner = connect("owner_admin", {
    DATABASE_URL_OWNER_ADMIN: scratch.urlFor("owner_admin"),
  });
  try {
    await embedPassages(owner.sql, { url, secret });
  } finally {
    await owner.close();
  }
  return scratch;
}

if (import.meta.main) {
  await seedPreview(PREVIEW_DATABASE);
  console.log(`seed-preview: the sample site is in the database ${PREVIEW_DATABASE}`);
}
