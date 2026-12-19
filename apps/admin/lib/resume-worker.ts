import { sanitizePdf } from "./resume-pdf.ts";

/**
 * Child process entry: reads one PDF from stdin, sanitizes it and writes one JSON line.
 * The parent bounds its time and memory; this file never touches the database or the env.
 */
const input = new Uint8Array(await new Response(Bun.stdin.stream()).arrayBuffer());
const result = await sanitizePdf(input);
const line = result.ok
  ? { ok: true, pages: result.pages, pdf: Buffer.from(result.pdf).toString("base64") }
  : { ok: false, reason: result.reason };
process.stdout.write(JSON.stringify(line));
