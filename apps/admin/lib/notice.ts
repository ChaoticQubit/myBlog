import assert from "node:assert/strict";
import type { NotifyResult } from "./deploy.ts";
import { returnPath } from "./request-guard.ts";

export type NoticeEnv = Record<string, string | undefined>;
export type Store = "database" | "file" | "live";
export type DeployState = NotifyResult;

const RERUN = "rerun `scripts/preview.sh --real`";
const SAMPLE =
  " The local preview is showing sample data (fixtures), so it will not show this change until you run `scripts/preview.sh --real`.";
const SAMPLE_KEYS: ReadonlySet<string> = new Set([
  "saved-database-local",
  "saved-file-local",
  "saved-file-prod",
]);
const STATUS_PARAM = "status";

/**
 * Every message the admin shows after a write, by key. Resume keys and saved keys live in the
 * same map so one status line serves every page. A saved key says where the data went and when
 * the public site will show it; "failed" carries its reason in the detail parameter.
 */
export const NOTICES: Readonly<Record<string, string>> = {
  uploaded: "Uploaded. The new version is stored but not active.",
  activated: "Activated. The public site shows it after its next build; it is not live until then.",
  deleted: "Deleted. The version and its file are gone.",
  active: "The active version cannot be deleted. Activate another version first.",
  rejected: "Rejected. Nothing was stored.",
  missing: "That version no longer exists.",
  unreadable: "That version has no passing upload check, so it was not activated.",
  failed: "Not saved.",
  "saved-database-local": `Saved to the local database. The public site shows this after its next build: in the local preview, ${RERUN}.`,
  "saved-database-scheduled":
    "Saved to the live database. The public site shows this after its next build: the Vercel deploy starts automatically in a few seconds and takes about 2 to 3 minutes.",
  "saved-database-failed":
    "Saved to the live database, but the deploy could not be started. The public site shows this after its next deploy.",
  "saved-file-local": `Saved to the file in your checkout. The public site shows this after its next build: in the local preview, ${RERUN}; for the live site, run \`bun run publish\` and Vercel then builds automatically.`,
  "saved-file-prod": `Saved to the file in your checkout. The live site does not see it yet: run \`bun run publish\`, then Vercel builds automatically. The local preview shows it after you ${RERUN}.`,
  "saved-live-local":
    "Saved to the local database. The chat in the local preview uses this from its next answer; no build is needed.",
  "saved-live-prod":
    "Saved to the live database. The public chat uses this from its next answer; no build or deploy is needed.",
};

/** The key for a successful save, from where it was stored, which target and what the deploy did. */
export function savedKey(store: Store, target: "local" | "prod", deploy?: DeployState): string {
  assert(target === "local" || target === "prod", "a saved notice needs a resolved target");
  if (store === "live") return `saved-live-${target}`;
  if (store === "file") return `saved-file-${target === "local" ? "local" : "prod"}`;
  if (target === "local") return "saved-database-local";
  if (deploy === "scheduled" || deploy === "coalesced") return "saved-database-scheduled";
  assert(deploy === "failed", "a prod database save needs the result of its deploy");
  return "saved-database-failed";
}

/**
 * The sentence a page appends to its own notice when a prod save also asked for a deploy.
 * A local save has none: nothing is deployed from the local target.
 */
export function deployNote(deploy: DeployState): string | undefined {
  if (deploy === "scheduled" || deploy === "coalesced") {
    return "The Vercel deploy starts automatically in a few seconds and takes about 2 to 3 minutes.";
  }
  if (deploy === "failed") {
    return "The deploy could not be started, so the public site shows this after its next deploy.";
  }
  return undefined;
}

/** The query string that carries a notice back to its page. */
export function noticeQuery(key: string, detail?: string): string {
  assert(key in NOTICES, "unknown notice key");
  const params = new URLSearchParams({ [STATUS_PARAM]: key });
  if (detail) params.set("detail", detail.slice(0, 300));
  return `?${params.toString()}`;
}

/**
 * The text for a key, or undefined for an unknown key. A local database save adds the sample
 * data sentence when the preview runs on fixtures. A failure appends its reason.
 */
export function noticeText(
  key: string | undefined,
  detail: string | undefined,
  env: NoticeEnv = process.env,
): string | undefined {
  if (key === undefined || !Object.hasOwn(NOTICES, key)) return undefined;
  let text = NOTICES[key] ?? "";
  if (SAMPLE_KEYS.has(key) && env.MYBLOG_CONTENT === "fixtures") text += SAMPLE;
  if ((key.startsWith("saved-") || key === "activated") && detail) text = `${text} ${detail}`;
  if ((key === "failed" || key === "rejected") && detail) {
    text += ` ${detail}${detail.endsWith(".") ? "" : "."}`;
  }
  return text;
}

type Params = { status?: string | string[]; detail?: string | string[] };

/** The notice text a page shows for its search parameters, or undefined when there is none. */
export function readNotice(params: Params, env: NoticeEnv = process.env): string | undefined {
  const key = typeof params.status === "string" ? params.status : undefined;
  const detail = typeof params.detail === "string" ? params.detail.slice(0, 300) : undefined;
  return noticeText(key, detail, env);
}

/** A 303 back to the page the form came from, carrying the notice key and its detail. */
export function redirectWithNotice(
  request: Request,
  fallback: string,
  key: string,
  detail?: string,
): Response {
  const base = returnPath(request.headers.get("referer"), request.headers.get("host") ?? "");
  const clean = base.split("?")[0] ?? "";
  const path = clean === "" || clean.endsWith("/save") ? fallback : clean;
  return new Response(null, {
    status: 303,
    headers: { Location: `${path}${noticeQuery(key, detail)}` },
  });
}
