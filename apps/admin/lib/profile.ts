import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  type Handle,
  loadProfile,
  type Profile,
  type ProfileInput,
  serializeProfile,
} from "@myblog/content/about";
import { FrontMatterError } from "@myblog/content/frontmatter";
import type { Connection } from "@myblog/db/client";
import { judgeRequest, returnPath } from "./request-guard.ts";
import {
  checkDisplayedTarget,
  connectResolved,
  type Env,
  type Resolved,
  resolveTarget,
} from "./target.ts";

export const CONTACT_KINDS = ["email", "github", "linkedin", "x", "web", "other"] as const;
export type ContactKind = (typeof CONTACT_KINDS)[number];
export type ContactLink = {
  readonly kind: ContactKind;
  readonly label: string;
  readonly url: string;
  readonly public: boolean;
};

export const MAX_CONTACT_LINKS = 20;
const MAX_LABEL = 100;
const MAX_URL = 500;
const MAX_FILE_BYTES = 1_000_000;
const CONTACT_URL = /^(https:\/\/|mailto:)\S+$/u;
const CONTACT_FIELDS = ["contactKind", "contactLabel", "contactUrl", "contactPublic"] as const;
const MISSING_TOKEN = `0:${createHash("sha256").update("").digest("hex")}`;

export class RequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "RequestError";
    this.status = status;
  }
}

/** The folder whose content/about.md is edited: ADMIN_CONTENT_ROOT, else the repository root. */
export function contentRoot(env: Env = process.env, cwd: string = process.cwd()): string {
  return env.ADMIN_CONTENT_ROOT || resolve(cwd, "../..");
}

export function profilePath(root: string): string {
  return join(root, "content", "about.md");
}

/**
 * Refuses a content folder or profile file that is a symbolic link or sits below one,
 * so a write can never leave the content root.
 */
export function assertPlainPath(root: string): void {
  const base = realpathSync(root);
  const dir = join(root, "content");
  if (existsSync(dir)) {
    assert(
      realpathSync(dir) === join(base, "content"),
      "content must not be or sit below a symbolic link",
    );
  }
  const file = profilePath(root);
  if (existsSync(file)) {
    assert(
      realpathSync(file) === join(base, "content", "about.md"),
      "content/about.md must not be or sit below a symbolic link",
    );
  }
}

/** The file's version as mtime:sha256, or a fixed token while it does not exist. */
export function fileToken(file: string): string {
  if (!existsSync(file)) return MISSING_TOKEN;
  const bytes = readFileSync(file);
  return `${Math.trunc(statSync(file).mtimeMs)}:${createHash("sha256").update(bytes).digest("hex")}`;
}

export type ProfileState =
  | { readonly state: "ok"; readonly profile: Profile; readonly token: string }
  | { readonly state: "unreadable"; readonly error: string };

/**
 * Reads the profile the way the page and the save both must: a missing file is an empty
 * profile, a file that exists but fails to load is "unreadable" and never gets a token.
 */
export function inspectProfile(root: string): ProfileState {
  try {
    const profile = loadProfile({ root, env: {} });
    return { state: "ok", profile, token: fileToken(profilePath(root)) };
  } catch (error) {
    return { state: "unreadable", error: error instanceof Error ? error.message : "unknown error" };
  }
}

/** The current file text, or undefined while the file does not exist. */
export function readProfileSource(file: string): string | undefined {
  if (!existsSync(file)) return undefined;
  if (statSync(file).size > MAX_FILE_BYTES) {
    throw new RequestError(400, `content/about.md is larger than ${MAX_FILE_BYTES} bytes`);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(file));
  } catch {
    throw new RequestError(400, "content/about.md is not valid UTF-8");
  }
}

/** Writes through a random staging file in the same folder, then renames it over the target. */
export function writeAtomic(file: string, content: string): void {
  const staging = `${file}.${randomBytes(8).toString("hex")}.tmp`;
  assert(dirname(staging) === dirname(file), "the staging file must sit beside its target");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(staging, content, { flag: "wx", mode: 0o644 });
  try {
    renameSync(staging, file);
  } catch (error) {
    unlinkSync(staging);
    throw error;
  }
}

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value.replace(/\r\n/g, "\n") : "";
}

function fields(form: FormData, name: string): string[] {
  return form.getAll(name).map((v) => (typeof v === "string" ? v.replace(/\r\n/g, "\n") : ""));
}

function optional(value: string): string | undefined {
  return value.trim() === "" ? undefined : value;
}

/** Reads the profile fields; blank handle rows are skipped, everything else goes to the serializer. */
export function parseProfileForm(form: FormData): ProfileInput {
  const labels = fields(form, "handleLabel");
  const urls = fields(form, "handleUrl");
  const handles: Handle[] = [];
  for (let i = 0; i < Math.max(labels.length, urls.length); i += 1) {
    const label = (labels[i] ?? "").trim();
    const url = (urls[i] ?? "").trim();
    if (label === "" && url === "") continue;
    handles.push({ label, url });
  }
  const shortBio = optional(field(form, "shortBio"));
  const longBio = optional(field(form, "longBio"));
  return {
    name: field(form, "name").trim(),
    ...(shortBio === undefined ? {} : { shortBio }),
    ...(longBio === undefined ? {} : { longBio }),
    handles,
    body: field(form, "body"),
  };
}

function isKind(value: string): value is ContactKind {
  return (CONTACT_KINDS as readonly string[]).includes(value);
}

/** Reads and validates the contact link rows in form order, with the table's own limits. */
export function parseContactForm(form: FormData): ContactLink[] {
  const kinds = fields(form, "contactKind");
  const labels = fields(form, "contactLabel");
  const urls = fields(form, "contactUrl");
  const flagged = new Set(fields(form, "contactPublic"));
  const links: ContactLink[] = [];
  for (let i = 0; i < kinds.length; i += 1) {
    const kind = kinds[i] ?? "";
    const label = (labels[i] ?? "").trim();
    const url = (urls[i] ?? "").trim();
    if (label === "" && url === "") continue;
    const at = `contact link ${links.length + 1}`;
    if (!isKind(kind)) throw new RequestError(400, `${at}: unknown kind`);
    if (label.length < 1 || label.length > MAX_LABEL) {
      throw new RequestError(400, `${at}: label must be 1 to ${MAX_LABEL} characters`);
    }
    if (url.length > MAX_URL || !CONTACT_URL.test(url)) {
      throw new RequestError(
        400,
        `${at}: url must be https: or mailto:, at most ${MAX_URL} characters`,
      );
    }
    links.push({ kind, label, url, public: flagged.has(String(i)) });
  }
  if (links.length > MAX_CONTACT_LINKS) {
    throw new RequestError(400, `at most ${MAX_CONTACT_LINKS} contact links`);
  }
  return links;
}

/** A hash of the link rows in order, proving the page read exactly these rows. */
export function linksToken(rows: readonly ContactLink[]): string {
  const flat = rows.map((r) => [r.kind, r.label, r.url, r.public]);
  return createHash("sha256").update(JSON.stringify(flat)).digest("hex");
}

/**
 * Replaces every contact link, in order, inside one transaction as owner_admin. With
 * expectedToken the current rows are read inside the transaction first; a mismatch throws
 * RequestError 409 and nothing is deleted.
 */
export async function replaceContactLinks(
  connection: Connection,
  links: readonly ContactLink[],
  expectedToken?: string,
): Promise<void> {
  assert(connection.role === "owner_admin", "contact links are written as owner_admin only");
  assert(links.length <= MAX_CONTACT_LINKS, "too many contact links");
  await connection.sql.begin(async (tx) => {
    if (expectedToken !== undefined) {
      const current = await tx<ContactLink[]>`
        select kind, label, url, public from contact_links order by position, id for update`;
      if (linksToken([...current]) !== expectedToken) {
        throw new RequestError(409, "the contact links changed since this page was shown");
      }
    }
    await tx`delete from contact_links where true`;
    for (const [position, link] of links.entries()) {
      await tx`
        insert into contact_links (kind, label, url, position, public)
        values (${link.kind}, ${link.label}, ${link.url}, ${position}, ${link.public})`;
    }
  });
}

export async function readContactLinks(connection: Connection): Promise<ContactLink[]> {
  const rows = await connection.sql<ContactLink[]>`
    select kind, label, url, public from contact_links order by position, id`;
  return [...rows];
}

function refuse(status: number, message: string): Response {
  return new Response(message, { status, headers: { "Content-Type": "text/plain" } });
}

function tryResolve(env: Env): Resolved | undefined {
  try {
    return resolveTarget(env);
  } catch {
    return undefined;
  }
}

/**
 * Handles one profile form POST. The request guard runs first, then the target is resolved
 * once and compared with the one the page displayed. Validation and the file conflict check
 * happen before anything is written; contact links are written in one transaction, then the file
 * by atomic rename.
 */
export async function handleProfileSave(
  request: Request,
  env: Env = process.env,
): Promise<Response> {
  const verdict = judgeRequest(
    request.method,
    request.headers.get("host"),
    request.headers.get("origin"),
  );
  if (!verdict.allowed) return refuse(403, verdict.reason);
  const form = await request.formData();
  const resolved = tryResolve(env);
  const check = checkDisplayedTarget(form.get("displayedTarget"), resolved?.target ?? "invalid");
  if (check === "invalid") return refuse(400, "missing displayed target");
  if (check === "stale") return refuse(409, "the target changed since this page was shown");
  if (resolved === undefined) return refuse(400, "the admin target cannot be resolved");
  try {
    const root = contentRoot(env);
    assertPlainPath(root);
    const file = profilePath(root);
    const state = inspectProfile(root);
    if (state.state === "unreadable") {
      return refuse(409, `content/about.md cannot be loaded, fix it by hand first: ${state.error}`);
    }
    const token = field(form, "token");
    if (token !== state.token)
      return refuse(409, "content/about.md changed since this page was shown");
    let content: string;
    try {
      content = serializeProfile(readProfileSource(file), parseProfileForm(form));
    } catch (error) {
      if (error instanceof FrontMatterError) throw new RequestError(400, error.message);
      throw error;
    }
    const links = parseContactForm(form);
    const seen = field(form, "linksToken");
    const sentLinks = CONTACT_FIELDS.some((name) => form.has(name));
    if (seen === "" && sentLinks) {
      return refuse(409, "the contact links were not read by this page, so they are not replaced");
    }
    if (seen !== "") await replaceContactLinks(connectResolved(resolved, env), links, seen);
    if (token !== fileToken(file)) return refuse(409, "content/about.md changed while saving");
    writeAtomic(file, content);
  } catch (error) {
    if (error instanceof RequestError) return refuse(error.status, error.message);
    return refuse(500, "the profile could not be saved");
  }
  const location = returnPath(request.headers.get("referer"), request.headers.get("host") ?? "");
  return new Response(null, { status: 303, headers: { Location: location } });
}
