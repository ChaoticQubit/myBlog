import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  decodeProfileBytes,
  type Handle,
  type Profile,
  type ProfileInput,
  parseProfileText,
  serializeProfile,
} from "@myblog/content/about";
import { FrontMatterError } from "@myblog/content/frontmatter";
import type { Connection } from "@myblog/db/client";
import { afterPublicSave, type NotifyResult } from "./deploy.ts";
import { deployNote, redirectWithNotice, savedKey } from "./notice.ts";
import { judgeRequest } from "./request-guard.ts";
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
export const CONTACT_LOCK_KEY = 726_951_302;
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

export type FileSnapshot = { readonly bytes: Buffer; readonly mtimeMs: number };

/**
 * Reads the file once through one descriptor, so the bytes and the modification time describe the
 * same version. Undefined while the file does not exist; anything but a plain file throws.
 */
export function snapshotFile(file: string): FileSnapshot | undefined {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error("content/about.md is not a regular file");
    if (stat.size > MAX_FILE_BYTES) {
      throw new Error(`content/about.md is larger than ${MAX_FILE_BYTES} bytes`);
    }
    return { bytes: readFileSync(fd), mtimeMs: stat.mtimeMs };
  } finally {
    closeSync(fd);
  }
}

/** A snapshot's version as mtime:sha256, or a fixed token while the file does not exist. */
export function tokenOf(snapshot: FileSnapshot | undefined): string {
  if (snapshot === undefined) return MISSING_TOKEN;
  return `${Math.trunc(snapshot.mtimeMs)}:${createHash("sha256").update(snapshot.bytes).digest("hex")}`;
}

/** The file's current version token. */
export function fileToken(file: string): string {
  return tokenOf(snapshotFile(file));
}

export type ProfileState =
  | {
      readonly state: "ok";
      readonly profile: Profile;
      readonly token: string;
      readonly source: string | undefined;
    }
  | { readonly state: "unreadable"; readonly error: string };

/**
 * Reads the profile the way the page and the save both must: one snapshot of the file gives the
 * parsed profile, the text to serialize from and the token, so none of them can disagree. A missing
 * file is an empty profile; a file that fails to load is "unreadable" and never gets a token.
 */
export function inspectProfile(
  root: string,
  read: (file: string) => FileSnapshot | undefined = snapshotFile,
): ProfileState {
  try {
    assertPlainPath(root);
    const snapshot = read(profilePath(root));
    const source = snapshot === undefined ? undefined : decodeProfileBytes(snapshot.bytes);
    return {
      state: "ok",
      profile: parseProfileText(source),
      token: tokenOf(snapshot),
      source,
    };
  } catch (error) {
    return { state: "unreadable", error: error instanceof Error ? error.message : "unknown error" };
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
 * Replaces every contact link, in order, inside one transaction as owner_admin. The transaction
 * first takes a fixed advisory lock, which exists even while the table is empty. With
 * expectedToken the current rows are read after that; a mismatch throws RequestError 409 and
 * nothing is deleted.
 */
export async function replaceContactLinks(
  connection: Connection,
  links: readonly ContactLink[],
  expectedToken?: string,
): Promise<void> {
  assert(connection.role === "owner_admin", "contact links are written as owner_admin only");
  assert(links.length <= MAX_CONTACT_LINKS, "too many contact links");
  await connection.sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(${CONTACT_LOCK_KEY})`;
    if (expectedToken !== undefined) {
      const current = await tx<ContactLink[]>`
        select kind, label, url, public from contact_links order by position, id`;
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

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c] ?? c);
}

function hidden(name: string, value: string): string {
  return `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;
}

function labelled(id: string, label: string, control: string): string {
  return `<p><label for="${id}">${escapeHtml(label)}</label> ${control}</p>`;
}

function textarea(form: FormData, name: string, label: string, rows: number): string {
  const id = `recover-${name}`;
  const control = `<textarea id="${id}" name="${name}" rows="${rows}" placeholder="${escapeHtml(label)}">${escapeHtml(field(form, name))}</textarea>`;
  return labelled(id, label, control);
}

function handleRows(form: FormData): string {
  const labels = fields(form, "handleLabel");
  const urls = fields(form, "handleUrl");
  const rows = Math.max(labels.length, urls.length);
  return Array.from({ length: rows }, (_, i) => {
    const n = i + 1;
    const text = `<input id="recover-handle-label-${n}" name="handleLabel" value="${escapeHtml(labels[i] ?? "")}" maxlength="100" placeholder="GitHub">`;
    const link = `<input id="recover-handle-url-${n}" name="handleUrl" value="${escapeHtml(urls[i] ?? "")}" maxlength="500" placeholder="https://github.com/your-name">`;
    return `<fieldset><legend>Handle ${n}</legend>${labelled(`recover-handle-label-${n}`, "Text shown on the site", text)}${labelled(`recover-handle-url-${n}`, "Link", link)}</fieldset>`;
  }).join("");
}

function contactRows(form: FormData): string {
  const kinds = fields(form, "contactKind");
  const labels = fields(form, "contactLabel");
  const urls = fields(form, "contactUrl");
  const flagged = new Set(fields(form, "contactPublic"));
  return kinds
    .map((kind, i) => {
      const options = CONTACT_KINDS.map(
        (k) => `<option value="${k}"${k === kind ? " selected" : ""}>${k}</option>`,
      ).join("");
      const n = i + 1;
      const type = `<select id="recover-contact-kind-${n}" name="contactKind">${options}</select>`;
      const text = `<input id="recover-contact-label-${n}" name="contactLabel" value="${escapeHtml(labels[i] ?? "")}" maxlength="100" placeholder="GitHub">`;
      const link = `<input id="recover-contact-url-${n}" name="contactUrl" value="${escapeHtml(urls[i] ?? "")}" maxlength="500" placeholder="https://github.com/your-name">`;
      const checked = flagged.has(String(i)) ? " checked" : "";
      const show = `<p><input id="recover-contact-public-${n}" type="checkbox" name="contactPublic" value="${i}"${checked}> <label for="recover-contact-public-${n}">Show on the public Contact page</label></p>`;
      return `<fieldset><legend>Contact link ${n}</legend>${labelled(`recover-contact-kind-${n}`, "Type", type)}${labelled(`recover-contact-label-${n}`, "Text shown on the site", text)}${labelled(`recover-contact-url-${n}`, "Link", link)}${show}</fieldset>`;
    })
    .join("");
}

/**
 * The page answered after the contact links were committed but the file was not written: the
 * notice, then the submitted form with the new file token and the new links token, so a resubmit
 * finishes the file save.
 */
function recoveryPage(
  status: 409 | 500,
  form: FormData,
  reason: string,
  token: string,
  committed: readonly ContactLink[],
): Response {
  const notice = `The contact links were saved, but the profile text was not saved: ${reason}. Your text is kept below; save again to finish.`;
  const name = `<input id="recover-name" name="name" value="${escapeHtml(field(form, "name"))}" maxlength="100" required placeholder="Your full name">`;
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Profile</title></head><body><main><h1>Profile</h1><p role="alert">${escapeHtml(notice)}</p><form method="post" action="/profile/save">${hidden("displayedTarget", field(form, "displayedTarget"))}${hidden("token", token)}${hidden("linksToken", linksToken(committed))}${labelled("recover-name", "Name", name)}${textarea(form, "shortBio", "Short bio", 3)}${textarea(form, "longBio", "Long bio", 4)}${textarea(form, "body", "Page body", 8)}<fieldset><legend>Handles</legend>${handleRows(form)}</fieldset><fieldset><legend>Contact links</legend>${contactRows(form)}</fieldset><button type="submit">Save profile</button></form></main></body></html>`;
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

function linksNote(target: "local" | "prod", deploy: NotifyResult | undefined): string {
  const stored = "The contact links are stored in the database and appear in the same build.";
  const note = deploy === undefined ? undefined : deployNote(deploy);
  return target === "prod" && note !== undefined ? `${stored} ${note}` : stored;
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
 * by atomic rename. When the links are committed and the file is not, the answer is a form with the
 * user's text and the new tokens, so a resubmit finishes the save.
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
  let committed: readonly ContactLink[] | undefined;
  let deploy: NotifyResult | undefined;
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
      content = serializeProfile(state.source, parseProfileForm(form));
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
    if (seen !== "") {
      await replaceContactLinks(connectResolved(resolved, env), links, seen);
      committed = links;
      deploy = afterPublicSave(resolved);
    }
    const current = fileToken(file);
    if (token !== current) {
      if (committed !== undefined) {
        return recoveryPage(409, form, "content/about.md changed while saving", current, committed);
      }
      return refuse(409, "content/about.md changed while saving");
    }
    writeAtomic(file, content);
  } catch (error) {
    if (committed !== undefined) {
      return recoveryPage(
        500,
        form,
        "content/about.md could not be written",
        field(form, "token"),
        committed,
      );
    }
    if (error instanceof RequestError) return refuse(error.status, error.message);
    return refuse(500, "the profile could not be saved");
  }
  return redirectWithNotice(
    request,
    "/profile",
    savedKey("file", resolved.target),
    committed === undefined ? undefined : linksNote(resolved.target, deploy),
  );
}
