import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { type Database, withDatabase } from "./database.ts";
import { ExportTooLarge, writeExport } from "./export.ts";

export type DownloadDeps = {
  database?: Database;
  limitBytes?: number;
  log?: (message: string, detail: unknown) => void;
};

/**
 * The handler of the download: the whole archive is written first, so a failure is a
 * refusal and never half a file. The file is unlinked at once and streamed from its handle.
 */
export function downloadRoute({
  database = withDatabase,
  limitBytes,
  log = console.error,
}: DownloadDeps = {}) {
  return async (): Promise<Response> => {
    let folder: string | null = null;
    const now = new Date();
    try {
      folder = await mkdtemp(join(tmpdir(), "myblog-export-"));
      const file = join(folder, "everything.tar.gz");
      await database((c) => writeExport(c, file, { limitBytes, now }));
      const handle = await open(file, "r");
      const { size } = await handle.stat();
      const stream = Readable.toWeb(handle.createReadStream()) as unknown as ReadableStream;
      const name = `myblog-everything-${now.toISOString().slice(0, 10)}.tar.gz`;
      return new Response(stream, {
        headers: {
          "Content-Type": "application/gzip",
          "Content-Length": String(size),
          "Content-Disposition": `attachment; filename="${name}"`,
        },
      });
    } catch (error) {
      log("the download failed", error instanceof Error ? error.message : String(error));
      const why = error instanceof ExportTooLarge ? "too-large" : "failed";
      return new Response(null, {
        status: 303,
        headers: { Location: `/settings/data?download=${why}` },
      });
    } finally {
      if (folder) await rm(folder, { recursive: true, force: true });
    }
  };
}
