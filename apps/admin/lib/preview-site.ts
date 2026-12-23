import type { Connection } from "@myblog/db/client";
import { blobsOf, diff } from "@myblog/site/diff";
import { readLive, stateAfter } from "@myblog/site/live";
import { releasedData } from "@myblog/site/pages/released";
import { openSite, type Site } from "@myblog/site/pages/views";
import { readSiteData, type SiteData } from "@myblog/site/site-data";
import { validateRelease } from "@myblog/site/validate";
import { readWorking } from "@myblog/site/working";
import type { PreviewVersion } from "@myblog/ui/lib/preview";
import { type Database, withDatabase } from "./database.ts";

export type Preview =
  | { readonly state: "site"; readonly site: Site }
  | { readonly state: "unreleased" }
  | { readonly state: "refused"; readonly reasons: readonly string[] }
  | { readonly state: "unreadable" };

type Read = { readonly data: SiteData } | { readonly reasons: string[] };

const liveData = ({ sql }: Connection): Promise<SiteData> =>
  sql.begin("isolation level repeatable read read only", readSiteData) as Promise<SiteData>;

/**
 * What Make it live would leave live if every waiting change went, and the release's own rules
 * applied to it. An item that cannot be read stays as it is live, as it would there.
 */
async function changedData(connection: Connection): Promise<Read> {
  const working = await readWorking(connection);
  const live = await readLive(connection);
  const next = stateAfter(live, diff(working.snapshots, live, working.problems));
  const problems = validateRelease(next);
  if (problems.length > 0) {
    return { reasons: problems.map(({ title, reason }) => `${title}: ${reason}`) };
  }
  const hashes = [...new Set(next.flatMap(blobsOf))];
  const blobs = await connection.sql<{ hash: string; mime: string }[]>`
    select hash, mime from blobs where hash = any (${hashes})
    union
    select sha256, 'application/pdf' from resume_pdfs where sha256 = any (${hashes})`;
  const items = next.map((item) => ({ ...item, hash: "" }));
  return { data: { release: null, items, blobs: [...blobs] } };
}

export type PreviewDeps = {
  readonly database?: Database;
  readonly log?: (message: string, detail: object) => void;
};

/** One version of the site, ready to draw. It reads and writes nothing else. */
export async function readPreview(
  version: PreviewVersion,
  { database = withDatabase, log = console.error }: PreviewDeps = {},
): Promise<Preview> {
  try {
    const read = await database(async (connection): Promise<Read> => {
      if (version === "changes") return changedData(connection);
      return { data: await liveData(connection) };
    });
    if ("reasons" in read) return { state: "refused", reasons: read.reasons };
    const site = await openSite(releasedData(read.data));
    return site ? { state: "site", site } : { state: "unreleased" };
  } catch (error) {
    const { name, code } = error as { name?: string; code?: string };
    log("the preview could not be read", { name, code });
    return { state: "unreadable" };
  }
}

/** The bytes of the résumé the version shows, or undefined when it shows none. */
export async function readPreviewResume(
  version: PreviewVersion,
  deps: PreviewDeps = {},
): Promise<Uint8Array | undefined> {
  const preview = await readPreview(version, deps);
  if (preview.state !== "site" || !preview.site.index.on("resume")) return undefined;
  const hash = preview.site.index.resumePdf;
  if (hash === undefined) return undefined;
  const [found] = await (deps.database ?? withDatabase)(
    ({ sql }) => sql<{ bytes: Uint8Array }[]>`
      select bytes from blobs where hash = ${hash}
      union all
      select content from resume_pdfs where sha256 = ${hash}
      limit 1`,
  );
  return found?.bytes;
}
