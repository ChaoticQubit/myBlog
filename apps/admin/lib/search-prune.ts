import type { Connection } from "@myblog/db/client";

/**
 * Deletes the search passages of projects that are no longer public, so a project hidden,
 * withdrawn or made private in the admin stops appearing in search at once. It only removes;
 * new and edited project text waits for the next reindex.
 */
export async function pruneProjectPassages(connection: Connection): Promise<number> {
  const gone = await connection.sql`
    delete from search_passages
    where source_type = 'project' and source_id not in (select slug from public_projects)
    returning id`;
  return gone.length;
}

/** Runs the prune after a save and never throws, so a failure cannot undo or block the save. */
export async function afterProjectSave(connection: Connection): Promise<number | null> {
  try {
    return await pruneProjectPassages(connection);
  } catch {
    console.error("search: stale project passages could not be removed");
    return null;
  }
}
