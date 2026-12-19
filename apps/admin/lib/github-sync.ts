import assert from "node:assert/strict";
import { RESERVED_SLUGS } from "@myblog/content/reserved";
import type { Connection } from "@myblog/db/client";

export const GITHUB_API = "https://api.github.com";
export const MAX_REPOSITORIES = 1000;
export const MAX_DESCRIPTION = 500;
export const MAX_TOPICS = 20;
export const MAX_POSITION = 9999;
const PER_PAGE = 100;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const LOGIN_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const NAME_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;
const TOPIC_PATTERN = /^[a-z0-9][a-z0-9-]{0,49}$/;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_SLUG = 80;
const MAX_SLUG_ATTEMPTS = 1000;

export type RepositoryRecord = {
  githubId: number;
  owner: string;
  ownerId: number;
  name: string;
  fullName: string;
  htmlUrl: string;
  description: string | null;
  language: string | null;
  isFork: boolean;
  isArchived: boolean;
  topics: string[];
};

export type GithubFailure =
  "rate_limited" | "http" | "network" | "malformed" | "too_large" | "stale";

export class GithubError extends Error {
  readonly failure: GithubFailure;
  constructor(failure: GithubFailure, message: string) {
    super(message);
    this.name = "GithubError";
    this.failure = failure;
  }
}

export type FetchOptions = {
  login: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  maxAttempts?: number;
  maxWaitMs?: number;
  maxPages?: number;
  timeoutMs?: number;
};

export type SyncOptions = FetchOptions & {
  beforeSwap?: () => void | Promise<void>;
};

export type SyncResult =
  | {
      status: "complete";
      batchId: number;
      fetched: number;
      skipped: number;
      created: number;
      missing: number;
    }
  | { status: "failed"; batchId: number | null; error: string };

/**
 * Turns remote text into plain text: control, format and line separator characters are
 * dropped, whitespace is collapsed, and the result is cut to max code points.
 * An empty result is null. Callers must still render it as text, never as HTML.
 */
export function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const flat = value
    .replace(/[\r\n\t\v\f\u2028\u2029]+/g, " ")
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  if (flat === "") return null;
  return Array.from(flat).slice(0, max).join("");
}

/** Validates one item of the GitHub list. A record that fails any rule is dropped, never repaired. */
export function parseRepository(raw: unknown, login: string): RepositoryRecord | null {
  if (typeof raw !== "object" || raw === null) return null;
  const item = raw as Record<string, unknown>;
  const id = item.id;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) return null;
  if (item.private !== false) return null;
  if (item.visibility !== undefined && item.visibility !== "public") return null;
  const name = item.name;
  if (typeof name !== "string" || !NAME_PATTERN.test(name) || name === "." || name === "..") {
    return null;
  }
  const ownerObject = item.owner as { login?: unknown; id?: unknown } | null | undefined;
  const ownerId = ownerObject?.id;
  if (typeof ownerId !== "number" || !Number.isSafeInteger(ownerId) || ownerId < 1) return null;
  const ownerRaw = ownerObject?.login;
  if (typeof ownerRaw !== "string" || !LOGIN_PATTERN.test(ownerRaw)) return null;
  if (ownerRaw.toLowerCase() !== login.toLowerCase()) return null;
  const topics = Array.isArray(item.topics)
    ? item.topics.filter((t): t is string => typeof t === "string" && TOPIC_PATTERN.test(t))
    : [];
  return {
    githubId: id,
    owner: ownerRaw,
    ownerId,
    name,
    fullName: `${ownerRaw}/${name}`,
    htmlUrl: `https://github.com/${ownerRaw}/${name}`,
    description: cleanText(item.description, MAX_DESCRIPTION),
    language: cleanText(item.language, 50),
    isFork: item.fork === true,
    isArchived: item.archived === true,
    topics: [...new Set(topics)].slice(0, MAX_TOPICS),
  };
}

/** The rel="next" target of a Link header, or null when there is none. */
export function nextLink(header: string | null): string | null {
  if (header === null) return null;
  for (const part of header.split(",")) {
    const match = /^\s*<([^>]*)>\s*;\s*rel="?next"?\s*$/.exec(part);
    if (match?.[1]) return match[1];
  }
  return null;
}

async function readCapped(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) throw new GithubError("too_large", "GitHub body is too large");
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new GithubError("too_large", "GitHub body is too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function rateWait(response: Response, now: number): number | null {
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter !== null && /^\d+$/.test(retryAfter)) return Number(retryAfter) * 1000;
  if (response.headers.get("x-ratelimit-remaining") === "0") {
    const reset = Number(response.headers.get("x-ratelimit-reset") ?? "");
    return Number.isFinite(reset) ? Math.max(0, reset * 1000 - now) : 60_000;
  }
  return null;
}

/**
 * Fetches every page of the login's public repositories and returns the valid records.
 * A next link must stay on the API host and be either the login's own listing or the numeric
 * form GitHub rewrites it to for the owner id seen on page one; a record of another owner id
 * is dropped. Only the API host is contacted, redirects are refused, bodies and waits are bounded,
 * 5xx and network errors retry with backoff, and a rate limit is waited out only when short.
 */
export async function fetchRepositories(
  options: FetchOptions,
): Promise<{ records: RepositoryRecord[]; skipped: number }> {
  const maxAttempts = options.maxAttempts ?? 3;
  assert(Number.isInteger(maxAttempts) && maxAttempts >= 1, "maxAttempts must be at least 1");
  const login = options.login;
  if (!LOGIN_PATTERN.test(login)) throw new GithubError("malformed", "invalid GitHub login");
  const base = new URL(options.baseUrl ?? GITHUB_API);
  const http = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = options.now ?? Date.now;
  const maxWaitMs = options.maxWaitMs ?? 60_000;
  const maxPages = options.maxPages ?? 50;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const records = new Map<number, RepositoryRecord>();
  let skipped = 0;
  let ownerId: number | null = null;
  let url: string | null =
    `${base.origin}/users/${login}/repos?type=owner&sort=full_name&per_page=${PER_PAGE}`;
  for (let page = 0; url !== null; page += 1) {
    if (page >= maxPages) throw new GithubError("too_large", "too many pages");
    let body = "";
    let link: string | null = null;
    for (let attempt = 1; ; attempt += 1) {
      let response: Response;
      try {
        response = await http(url, {
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
          headers: {
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "myblog-admin-sync",
          },
        });
      } catch (error) {
        if (attempt >= maxAttempts) {
          throw new GithubError("network", `GitHub request failed: ${(error as Error).message}`);
        }
        await sleep(250 * 2 ** (attempt - 1));
        continue;
      }
      if (response.status === 200) {
        body = await readCapped(response);
        link = response.headers.get("link");
        break;
      }
      await response.body?.cancel();
      const wait =
        response.status === 403 || response.status === 429 ? rateWait(response, now()) : null;
      if (wait !== null) {
        if (wait > maxWaitMs || attempt >= maxAttempts) {
          throw new GithubError("rate_limited", "GitHub rate limit reached");
        }
        await sleep(wait);
        continue;
      }
      if (response.status >= 500 && attempt < maxAttempts) {
        await sleep(250 * 2 ** (attempt - 1));
        continue;
      }
      throw new GithubError("http", `GitHub answered ${response.status}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      throw new GithubError("malformed", "GitHub sent invalid JSON");
    }
    if (!Array.isArray(parsed)) throw new GithubError("malformed", "GitHub sent no list");
    for (const raw of parsed) {
      const record = parseRepository(raw, login);
      if (record === null) {
        skipped += 1;
        continue;
      }
      ownerId ??= record.ownerId;
      if (record.ownerId !== ownerId) skipped += 1;
      else records.set(record.githubId, record);
    }
    if (records.size > MAX_REPOSITORIES)
      throw new GithubError("too_large", "too many repositories");
    const next = nextLink(link);
    if (next === null) {
      url = null;
    } else {
      const target = new URL(next, base);
      const listing = target.pathname === `/users/${login}/repos`;
      const byId = ownerId !== null && target.pathname === `/user/${ownerId}/repos`;
      if (target.origin !== base.origin || !(listing || byId)) {
        throw new GithubError("malformed", "GitHub sent an unexpected next page");
      }
      url = target.toString();
    }
  }
  return { records: [...records.values()], skipped };
}

/**
 * A site slug for a repository name: lower case, hyphen separated, at most 80 characters.
 * A taken, empty or reserved slug gets the numeric GitHub id so the result is always free.
 */
export function uniqueSlug(name: string, githubId: number, taken: ReadonlySet<string>): string {
  assert(Number.isSafeInteger(githubId) && githubId > 0, "githubId must be a positive integer");
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG)
    .replace(/-+$/g, "");
  const stem = base.slice(0, MAX_SLUG - 21).replace(/-+$/g, "");
  const numbered = `${stem}-${githubId}`;
  const first =
    base === "" ? [`repo-${githubId}`] : RESERVED_SLUGS.has(base) ? [numbered] : [base, numbered];
  const fallback = base === "" ? `repo-${githubId}` : numbered;
  const candidates = [...first];
  for (let n = 2; n <= MAX_SLUG_ATTEMPTS; n += 1) candidates.push(`${fallback}-${n}`);
  for (const candidate of candidates) {
    const slug = candidate.replace(/^-+/, "");
    if (SLUG_PATTERN.test(slug) && slug.length <= MAX_SLUG && !taken.has(slug)) return slug;
  }
  assert.fail("no free slug for repository");
}

function stagedRows(records: readonly RepositoryRecord[]) {
  return records.map((r) => ({
    github_id: r.githubId,
    owner: r.owner,
    owner_id: r.ownerId,
    name: r.name,
    full_name: r.fullName,
    html_url: r.htmlUrl,
    description: r.description,
    language: r.language,
    is_fork: r.isFork,
    is_archived: r.isArchived,
    topics: r.topics,
  }));
}

function failureText(error: unknown): string {
  const text = error instanceof Error ? error.message : "unknown error";
  return cleanText(text, 300) ?? "unknown error";
}

/**
 * Pulls the login's public repositories and swaps them in as one batch.
 * Remote data is fetched in full first. The swap then runs in one transaction: the records form
 * a staged set (one JSON parameter), are upserted by GitHub id, repositories absent from a
 * complete listing of the same numeric owner id (login only while no id is stored) become unknown, and each new repository gets a hidden project
 * with a position of at most MAX_POSITION. An empty listing, a listing that a newer completed sync
 * overtook, or any other failure changes nothing and a failed batch row records the error.
 * Existing projects are never touched, so a rename or a partial listing keeps every curated value.
 */
export async function syncRepositories(
  connection: Connection,
  options: SyncOptions,
): Promise<SyncResult> {
  assert(connection.role === "owner_admin", "sync must run as owner_admin");
  const sql = connection.sql;
  let fetched: { records: RepositoryRecord[]; skipped: number };
  let startedAt: string;
  try {
    const [clock] = await sql<{ t: string }[]>`select clock_timestamp()::text as t`;
    assert(clock !== undefined, "the database must answer the clock");
    startedAt = clock.t;
    fetched = await fetchRepositories(options);
    if (fetched.records.length === 0) {
      throw new GithubError(
        "malformed",
        `GitHub listed no usable public repositories (${fetched.skipped} skipped); nothing was changed`,
      );
    }
  } catch (error) {
    return recordFailure(connection, error);
  }
  try {
    return await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(4100001)`;
      const [newer] = await tx<{ newer: boolean }[]>`
        select exists (select 1 from sync_batches
          where status = 'complete' and started_at > ${startedAt}::timestamptz) as newer`;
      if (newer?.newer !== false) {
        throw new GithubError(
          "stale",
          "a newer sync completed while this listing was being fetched; nothing was changed",
        );
      }
      const [batch] = await tx<{ id: string }[]>`
        insert into sync_batches (status, started_at) values ('running', ${startedAt}::timestamptz)
        returning id::text as id`;
      assert(batch !== undefined, "a batch row must be created");
      const batchId = Number(batch.id);
      const staged = tx`(select s.github_id, s.owner, s.owner_id, s.name, s.full_name, s.html_url,
          s.description, s.language, s.is_fork, s.is_archived,
          array(select jsonb_array_elements_text(s.topics)) as topics
        from jsonb_to_recordset(${JSON.stringify(stagedRows(fetched.records))}::jsonb) as s(
          github_id bigint, owner text, owner_id bigint, name text, full_name text, html_url text,
          description text, language text, is_fork boolean, is_archived boolean, topics jsonb))`;
      await tx`insert into repositories (github_id, owner, owner_id, name, full_name, html_url, description,
          language, is_fork, is_archived, topics, observed_visibility, last_verified_at,
          fetched_at, sync_batch_id)
        select github_id, owner, owner_id, name, full_name, html_url, description, language, is_fork,
          is_archived, topics, 'public', now(), now(), ${batchId} from ${staged} as staged
        on conflict (github_id) do update set owner = excluded.owner,
          owner_id = excluded.owner_id, name = excluded.name,
          full_name = excluded.full_name, html_url = excluded.html_url,
          description = excluded.description, language = excluded.language,
          is_fork = excluded.is_fork, is_archived = excluded.is_archived,
          topics = excluded.topics, observed_visibility = 'public', last_verified_at = now(),
          fetched_at = now(), sync_batch_id = excluded.sync_batch_id`;
      await options.beforeSwap?.();
      const ownerId = fetched.records[0]?.ownerId;
      assert(ownerId !== undefined, "a non-empty listing must carry an owner id");
      const gone = await tx`update repositories set observed_visibility = 'unknown'
        where observed_visibility = 'public'
          and sync_batch_id is distinct from ${batchId}
          and (owner_id = ${ownerId} or (owner_id is null and lower(owner) = lower(${options.login})))`;
      const missing = gone.count;
      const slugRows = await tx<{ slug: string }[]>`select slug from projects`;
      const taken = new Set(slugRows.map((row) => row.slug));
      const fresh = await tx<{ id: string; github_id: string; name: string }[]>`
        select r.id::text as id, r.github_id::text as github_id, r.name from repositories r
        where not exists (select 1 from projects p where p.repository_id = r.id)
        order by r.github_id`;
      const [tail] = await tx<
        { top: number }[]
      >`select coalesce(max(position), 0) as top from projects`;
      let position = Math.min((tail?.top ?? 0) + 1, MAX_POSITION);
      for (const repo of fresh) {
        const slug = uniqueSlug(repo.name, Number(repo.github_id), taken);
        taken.add(slug);
        await tx`insert into projects (slug, repository_id, hidden, position)
          values (${slug}, ${Number(repo.id)}, true, ${position})`;
        position = Math.min(position + 1, MAX_POSITION);
      }
      await tx`update sync_batches set status = 'complete', finished_at = now(),
        repository_count = ${fetched.records.length} where id = ${batchId}`;
      return {
        status: "complete" as const,
        batchId,
        fetched: fetched.records.length,
        skipped: fetched.skipped,
        created: fresh.length,
        missing,
      };
    });
  } catch (error) {
    return recordFailure(connection, error);
  }
}

async function recordFailure(connection: Connection, error: unknown): Promise<SyncResult> {
  const message = failureText(error);
  try {
    const [row] = await connection.sql<{ id: string }[]>`
      insert into sync_batches (status, finished_at, error)
      values ('failed', now(), ${message}) returning id::text as id`;
    return { status: "failed", batchId: row ? Number(row.id) : null, error: message };
  } catch {
    return { status: "failed", batchId: null, error: message };
  }
}
