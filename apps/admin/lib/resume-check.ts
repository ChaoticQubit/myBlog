import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";

export const MAX_PDF_BYTES = 5 * 1024 * 1024;
export const MAX_PAGES = 200;
export const TOO_COMPLEX = "the PDF is too complex";
export const ENCRYPTED_REASON = "the PDF is encrypted; upload an unencrypted copy";
const MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d];

export type Sanitized =
  | {
      readonly ok: true;
      readonly pages: number;
      readonly size: number;
      readonly sha256: string;
      readonly pdf: Uint8Array;
    }
  | { readonly ok: false; readonly reason: string };

/** The cheap checks that need no parser: the size cap and the %PDF- header. */
export function precheckPdf(bytes: Uint8Array): string | undefined {
  if (bytes.length > MAX_PDF_BYTES) return `the file is larger than ${MAX_PDF_BYTES} bytes`;
  if (bytes.length < MAGIC.length || MAGIC.some((byte, i) => bytes[i] !== byte)) {
    return "the file is not a PDF (missing %PDF- header)";
  }
  return undefined;
}

export const CHECK_TIMEOUT_MS = 10_000;
export const CHECK_MEMORY_KIB = 2_097_152;
const MAX_REPLY_BYTES = Math.ceil((MAX_PDF_BYTES * 4) / 3) + 4096;

export type CheckOptions = { readonly timeoutMs?: number; readonly memoryKiB?: number };

function workerPath(): string {
  const candidates = [
    process.env.RESUME_WORKER ?? "",
    join(process.cwd(), "lib", "resume-worker.ts"),
    join(process.cwd(), "apps", "admin", "lib", "resume-worker.ts"),
  ];
  const found = candidates.find((file) => file !== "" && existsSync(file));
  assert(found !== undefined, "resume-worker.ts was not found next to the admin sources");
  return found;
}

async function readCapped(
  stream: ReadableStream<Uint8Array>,
  cap: number,
): Promise<Uint8Array | undefined> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.length;
    if (total > cap) return undefined;
    chunks.push(chunk);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

function parseReply(raw: Uint8Array): Sanitized | undefined {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const reply = value as Record<string, unknown>;
  if (reply.ok === false && typeof reply.reason === "string") {
    return { ok: false, reason: reply.reason };
  }
  if (reply.ok !== true || typeof reply.pdf !== "string") return undefined;
  const pages = reply.pages;
  if (typeof pages !== "number" || !Number.isInteger(pages) || pages < 1 || pages > MAX_PAGES) {
    return undefined;
  }
  const pdf = new Uint8Array(Buffer.from(reply.pdf, "base64"));
  if (pdf.length > MAX_PDF_BYTES || precheckPdf(pdf) !== undefined) return undefined;
  const sha256 = createHash("sha256").update(pdf).digest("hex");
  return { ok: true, pages, size: pdf.length, sha256, pdf };
}

/**
 * Sanitizes a PDF in a child process with a wall-clock limit and a virtual memory cap.
 * The child gets no environment but PATH. A child that overruns, is killed, crashes or
 * answers badly is reported as too complex; the caller never hangs and never crashes.
 */
export async function checkPdf(bytes: Uint8Array, options: CheckOptions = {}): Promise<Sanitized> {
  const early = precheckPdf(bytes);
  if (early !== undefined) return { ok: false, reason: early };
  const timeoutMs = options.timeoutMs ?? CHECK_TIMEOUT_MS;
  const memoryKiB = options.memoryKiB ?? CHECK_MEMORY_KIB;
  assert(timeoutMs > 0 && memoryKiB > 0, "the limits must be positive");
  const child = Bun.spawn(
    [
      "sh",
      "-c",
      `ulimit -c 0 && ulimit -v ${Math.floor(memoryKiB)} && exec "$0" "$1"`,
      process.execPath,
      workerPath(),
    ],
    {
      stdin: bytes,
      stdout: "pipe",
      stderr: "ignore",
      env: { PATH: process.env.PATH ?? "" },
      killSignal: "SIGKILL",
    },
  );
  const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
  try {
    const [reply, code] = await Promise.all([
      readCapped(child.stdout, MAX_REPLY_BYTES).then((raw) => {
        if (raw === undefined) child.kill("SIGKILL");
        return raw;
      }),
      child.exited,
    ]);
    if (code !== 0 || reply === undefined) return { ok: false, reason: TOO_COMPLEX };
    return parseReply(reply) ?? { ok: false, reason: TOO_COMPLEX };
  } finally {
    clearTimeout(timer);
    child.kill("SIGKILL");
  }
}

export type Declared = { readonly sha256: string; readonly pages: number };
export type ActiveInfo = {
  readonly sha256: string;
  readonly pages: number | null;
  readonly sanitized: boolean;
};

/**
 * Lists how content/resume.yaml and the active PDF disagree. An empty list means they are
 * paired. An active row that never passed the upload check is always a problem, never clear.
 */
export function compareResume(
  declared: Declared | undefined,
  active: ActiveInfo | undefined,
): string[] {
  if (declared === undefined && active === undefined) return [];
  if (active === undefined) return ["content/resume.yaml declares a PDF but none is active"];
  const problems: string[] = [];
  if (!active.sanitized || active.pages === null) {
    problems.push("the active PDF did not pass the upload check; delete it and upload it again");
  }
  if (declared === undefined) {
    problems.push("content/resume.yaml declares no pdf block, so the active PDF is unpaired");
    return problems;
  }
  if (declared.sha256 !== active.sha256) {
    problems.push(
      `the declared digest ${declared.sha256.slice(0, 12)} differs from the active digest ${active.sha256.slice(0, 12)}`,
    );
  }
  if (active.pages !== null && declared.pages !== active.pages) {
    problems.push(`the declared ${declared.pages} pages differ from the active ${active.pages}`);
  }
  return problems;
}

export type DeclaredRead =
  | { readonly ok: true; readonly declared: Declared | undefined }
  | { readonly ok: false; readonly error: string };

/**
 * Reads the declared PDF block through the given loader. A loader that throws, as one does
 * for a malformed content/resume.yaml, becomes an error value so the page can show it.
 */
export function readDeclared(load: () => { readonly pdf?: Declared } | undefined): DeclaredRead {
  try {
    return { ok: true, declared: load()?.pdf };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
