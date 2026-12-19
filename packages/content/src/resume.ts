import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { assertNotProduction } from "../../../fixtures/guard";
import { ContentError } from "./load";

export const RESUME_KINDS = ["role", "education", "project", "skill"] as const;
export type ResumeKind = (typeof RESUME_KINDS)[number];
export type ResumeEvidence = { readonly label: string; readonly href: string };
export type ResumeEntry = {
  readonly kind: ResumeKind;
  readonly title: string;
  readonly organization?: string;
  readonly start?: string;
  readonly end?: string;
  readonly description?: string;
  readonly evidence: readonly ResumeEvidence[];
};
export type DeclaredPdf = { readonly sha256: string; readonly pages: number };
export type Resume = {
  readonly name: string;
  readonly updated: string;
  readonly pdf?: DeclaredPdf;
  readonly entries: readonly ResumeEntry[];
  readonly origin: "content" | "fixtures";
};

const MAX_BYTES = 200_000;
const DATE = /^\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$/;
const SHA256 = /^[0-9a-f]{64}$/;

type Raw = Record<string, unknown>;

function isRaw(value: unknown): value is Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(raw: Raw, key: string, where: string, problems: string[], required = false): string {
  const value = raw[key];
  if (value === undefined || value === null) {
    if (required) problems.push(`${where}: ${key} is required`);
    return "";
  }
  if (typeof value !== "string" || value.trim() === "" || value.length > 2000) {
    problems.push(`${where}: ${key} must be a non-empty string of at most 2000 characters`);
    return "";
  }
  return value;
}

function dateText(raw: Raw, key: string, where: string, problems: string[], allowPresent: boolean) {
  const value = raw[key];
  if (value === undefined || value === null) return "";
  const asText = value instanceof Date ? value.toISOString().slice(0, 10) : String(value);
  if (asText === "present" && allowPresent) return asText;
  if (!DATE.test(asText)) problems.push(`${where}: ${key} must be YYYY, YYYY-MM or YYYY-MM-DD`);
  return asText;
}

function safeHref(href: string): boolean {
  if (href.startsWith("/") && !href.startsWith("//")) return true;
  try {
    return new URL(href).protocol === "https:";
  } catch {
    return false;
  }
}

function readEvidence(value: unknown, where: string, problems: string[]): ResumeEvidence[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    problems.push(`${where}: evidence must be a list`);
    return [];
  }
  const out: ResumeEvidence[] = [];
  for (const [i, item] of value.entries()) {
    const at = `${where}.evidence[${i}]`;
    if (!isRaw(item)) {
      problems.push(`${at}: must be a mapping`);
      continue;
    }
    const label = text(item, "label", at, problems, true);
    const href = text(item, "href", at, problems, true);
    if (href !== "" && !safeHref(href)) problems.push(`${at}: href must be a path or an https URL`);
    if (label !== "" && href !== "") out.push({ label, href });
  }
  return out;
}

function readEntry(value: unknown, i: number, problems: string[]): ResumeEntry | undefined {
  const where = `entries[${i}]`;
  if (!isRaw(value)) return void problems.push(`${where}: must be a mapping`);
  const kind = value.kind;
  if (!RESUME_KINDS.includes(kind as ResumeKind)) {
    return void problems.push(`${where}: kind must be one of ${RESUME_KINDS.join(", ")}`);
  }
  const title = text(value, "title", where, problems, true);
  const organization = text(value, "organization", where, problems);
  const start = dateText(value, "start", where, problems, false);
  const end = dateText(value, "end", where, problems, true);
  const description = text(value, "description", where, problems);
  const evidence = readEvidence(value.evidence, where, problems);
  return {
    kind: kind as ResumeKind,
    title,
    ...(organization === "" ? {} : { organization }),
    ...(start === "" ? {} : { start }),
    ...(end === "" ? {} : { end }),
    ...(description === "" ? {} : { description }),
    evidence,
  };
}

function readPdf(value: unknown, problems: string[]): DeclaredPdf | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isRaw(value)) return void problems.push("pdf: must be a mapping");
  const sha256 = value.sha256;
  const pages = value.pages;
  const before = problems.length;
  if (typeof sha256 !== "string" || !SHA256.test(sha256)) {
    problems.push("pdf.sha256: must be 64 lowercase hex characters");
  }
  if (typeof pages !== "number" || !Number.isInteger(pages) || pages < 1 || pages > 1000) {
    problems.push("pdf.pages: must be a whole number from 1 to 1000");
  }
  if (problems.length > before || typeof sha256 !== "string" || typeof pages !== "number") return;
  return { sha256, pages };
}

/** Parses the text of a résumé file; every problem found is listed in one ContentError. */
export function parseResume(source: string, label: string): Omit<Resume, "origin"> {
  const problems: string[] = [];
  let raw: unknown;
  try {
    raw = parse(source);
  } catch (error) {
    throw new ContentError([`${label}: ${(error as Error).message.split("\n")[0]}`]);
  }
  if (!isRaw(raw)) throw new ContentError([`${label}: must be a mapping`]);
  const name = text(raw, "name", label, problems, true);
  const updated = dateText(raw, "updated", label, problems, false);
  if (updated === "") problems.push(`${label}: updated is required`);
  const pdf = readPdf(raw.pdf, problems);
  const entriesRaw = raw.entries;
  const entries: ResumeEntry[] = [];
  if (!Array.isArray(entriesRaw)) problems.push(`${label}: entries must be a list`);
  else
    entriesRaw.forEach((item, i) => {
      const entry = readEntry(item, i, problems);
      if (entry) entries.push(entry);
    });
  if (problems.length > 0) throw new ContentError(problems.map((p) => `${label}: ${p}`));
  return { name, updated, ...(pdf ? { pdf } : {}), entries };
}

function readFileIfPresent(path: string): string | undefined {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile()) throw new ContentError([`${path}: must be a regular file, not a link`]);
    if (stat.size > MAX_BYTES) throw new ContentError([`${path}: larger than ${MAX_BYTES} bytes`]);
    return new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * Reads content/resume.yaml under the root. Without it, a non-production build falls back to
 * fixtures/resume.yaml, and a production build returns undefined so the page can be left out.
 * MYBLOG_CONTENT=fixtures forces the fixture; a production build refuses that.
 */
export function loadResume(options: {
  readonly root: string;
  readonly env?: Record<string, string | undefined>;
}): Resume | undefined {
  const env = options.env ?? process.env;
  if (
    env.MYBLOG_CONTENT !== undefined &&
    env.MYBLOG_CONTENT !== "" &&
    env.MYBLOG_CONTENT !== "fixtures"
  ) {
    throw new Error(`MYBLOG_CONTENT must be "fixtures" or unset, not ${env.MYBLOG_CONTENT}`);
  }
  const forced = env.MYBLOG_CONTENT === "fixtures";
  const own = forced ? undefined : readFileIfPresent(join(options.root, "content", "resume.yaml"));
  if (own !== undefined) return { ...parseResume(own, "content/resume.yaml"), origin: "content" };
  if (!forced && env.VERCEL_ENV === "production") return undefined;
  assertNotProduction(env);
  const sample = readFileIfPresent(join(options.root, "fixtures", "resume.yaml"));
  if (sample === undefined) return undefined;
  return { ...parseResume(sample, "fixtures/resume.yaml"), origin: "fixtures" };
}
