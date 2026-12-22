import assert from "node:assert/strict";
import { RESERVED_SLUGS } from "@myblog/content/reserved";
import type { Connection } from "@myblog/db/client";
import { PROJECT_STATUSES, type ProjectStatus } from "@myblog/site/kinds";
import { readLive } from "@myblog/site/live";
import { parseItem } from "@myblog/site/parse";
import { itemStates } from "@myblog/site/states";
import { readWorking } from "@myblog/site/working";
import type { Blocked, ProjectCard } from "@myblog/ui/admin/ProjectScreens";
import type { Problem } from "@myblog/ui/admin/useSave";
import { type ActionDeps, action, type Parsed, type Tx } from "./action.ts";
import { withDatabase } from "./database.ts";
import { defaultGithubLogin, isGithubLogin } from "./github-login.ts";
import { cleanText, MAX_POSITION, type SyncResult, syncRepositories } from "./github-sync.ts";
import { afterProjectSave } from "./search-prune.ts";

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ID_PATTERN = /^[1-9]\d{0,14}$/;
const MAX_SLUG = 80;
const MAX_TITLE = 120;
const MAX_SUMMARY = 500;
const ORDER_LOCK = 4100001;
const SYNC_LOCK = 4100002;
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost"]);

const UNREADABLE = "The changes could not be read. Reload the page and try again.";
const LABELS: Readonly<Record<string, string>> = {
  slug: "Web address",
  title: "Title",
  summary: "Summary",
  description: "Description",
  status: "Status",
  featured: "Featured",
  demoUrl: "Demo address",
  links: "Links",
  language: "Language",
  topics: "Topics",
  repositoryUrl: "Repository address",
};
const REFUSED: Readonly<Record<Blocked, string>> = {
  private: "This repository is private on GitHub, so it cannot be switched on.",
  gone: "This repository is no longer public on GitHub, so it cannot be switched on.",
  withdrawn: "This project is withdrawn, so it cannot be switched on.",
};

/**
 * Why visitors cannot see a project whatever its switch says, or null. This repeats the rule of
 * the public_projects view; a project with no repository has no visibility.
 */
export function blockedReason(row: {
  withdrawn: boolean;
  visibility: string | null;
}): Blocked | null {
  if (row.withdrawn) return "withdrawn";
  if (row.visibility === null || row.visibility === "public") return null;
  return row.visibility === "private" ? "private" : "gone";
}

type Placed = { readonly id: string; readonly position: number };

/**
 * The rows whose position must change for the given order to have no gaps and no ties. The first
 * position is chosen so that as few rows as possible change, as each change reads as an edit.
 */
export function renumbered(ordered: readonly Placed[]): Placed[] {
  const highest = MAX_POSITION - ordered.length + 1;
  assert(highest >= 0, "there are more projects than positions");
  const votes = new Map<number, number>();
  ordered.forEach(({ position }, at) => {
    const first = Math.min(Math.max(position - at, 0), highest);
    if (first === position - at) votes.set(first, (votes.get(first) ?? 0) + 1);
  });
  const lowest = Math.min(highest, ...ordered.map((row) => row.position));
  let first = Math.max(lowest, 0);
  for (const [candidate, count] of votes) {
    if (count > (votes.get(first) ?? 0)) first = candidate;
  }
  return ordered.flatMap(({ id, position }, at) =>
    position === first + at ? [] : [{ id, position: first + at }],
  );
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasExactly = (value: unknown, keys: readonly string[]): value is Record<string, unknown> =>
  isObject(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));

const unreadable = { ok: false, problems: [{ path: "", reason: UNREADABLE }] } as const;
const isId = (value: unknown): value is string =>
  typeof value === "string" && ID_PATTERN.test(value);

export function parseShow(value: unknown): Parsed<{ id: string; shown: boolean }> {
  if (!hasExactly(value, ["id", "shown"])) return unreadable;
  const { id, shown } = value;
  if (!isId(id) || typeof shown !== "boolean") return unreadable;
  return { ok: true, data: { id, shown } };
}

export function parseMove(value: unknown): Parsed<{ id: string; by: -1 | 1 }> {
  if (!hasExactly(value, ["id", "by"])) return unreadable;
  const { id, by } = value;
  if (!isId(id) || (by !== -1 && by !== 1)) return unreadable;
  return { ok: true, data: { id, by } };
}

export type Details = {
  id: string;
  slug: string;
  title: string | null;
  summary: string | null;
  description: string | null;
  status: ProjectStatus;
  featured: boolean;
  demoUrl: string | null;
  links: { label: string; url: string }[];
};

const DETAIL_KEYS = [
  "id",
  "slug",
  "title",
  "summary",
  "description",
  "status",
  "featured",
  "demoUrl",
  "links",
] as const;

function isHttps(url: string): boolean {
  if (!url.startsWith("https://") || /\s/.test(url)) return false;
  const parsed = URL.parse(url);
  return parsed !== null && parsed.username === "" && parsed.password === "";
}

const HTTPS = "must be an address that starts with https://, without a user name";
const oneLine = (value: string) => cleanText(value, Number.MAX_SAFE_INTEGER);
const longer = (value: string | null, max: number) => value !== null && [...value].length > max;

/** A path such as links.1.url as the words on the screen. */
function labelOf(path: string): string {
  const [field = "", at, part] = path.split(".");
  if (field === "links" && at !== undefined) {
    return `Link ${Number(at) + 1} ${part === "url" ? "address" : "name"}`;
  }
  return LABELS[field] ?? "Details";
}

const worded = ({ path, reason }: Problem): Problem => ({
  path,
  reason: `${labelOf(path)} ${reason}.`,
});

/**
 * Reads what the drawer sends. Each rule the public reader applies to a project is applied here,
 * so a save cannot make a project unreadable.
 */
export function parseDetails(value: unknown): Parsed<Details> {
  if (!hasExactly(value, DETAIL_KEYS)) return unreadable;
  const { id, slug, title, summary, description, status, featured, demoUrl, links } = value;
  if (
    !isId(id) ||
    typeof slug !== "string" ||
    typeof title !== "string" ||
    typeof summary !== "string" ||
    typeof description !== "string" ||
    typeof demoUrl !== "string"
  ) {
    return unreadable;
  }
  const problems: Problem[] = [];
  const wrong = (path: string, reason: string) => problems.push(worded({ path, reason }));
  const address = slug.trim();
  if (!SLUG_PATTERN.test(address) || address.length > MAX_SLUG) {
    wrong("slug", "must be lower case words joined by hyphens");
  } else if (RESERVED_SLUGS.has(address)) {
    wrong("slug", "is used by the site itself. Choose another");
  }
  const name = oneLine(title);
  if (longer(name, MAX_TITLE)) wrong("title", `must be at most ${MAX_TITLE} characters`);
  const short = oneLine(summary);
  if (longer(short, MAX_SUMMARY)) wrong("summary", `must be at most ${MAX_SUMMARY} characters`);
  const long = description.replace(/\r\n?/g, "\n").trim() || null;
  if (!PROJECT_STATUSES.includes(status as ProjectStatus)) wrong("status", "is not one offered");
  if (typeof featured !== "boolean") wrong("featured", "must be on or off");
  const demo = demoUrl.trim() || null;
  if (demo !== null && !isHttps(demo)) wrong("demoUrl", HTTPS);
  const kept: { label: string; url: string; at: number }[] = [];
  if (!Array.isArray(links)) wrong("links", "could not be read");
  for (const [at, link] of (Array.isArray(links) ? links : []).entries()) {
    if (!hasExactly(link, ["label", "url"])) return unreadable;
    if (typeof link.label !== "string" || typeof link.url !== "string") return unreadable;
    const label = oneLine(link.label) ?? "";
    const url = link.url.trim();
    if (label === "" && url === "") continue;
    if (label === "") wrong(`links.${at}.label`, "is missing");
    if (!isHttps(url)) wrong(`links.${at}.url`, HTTPS);
    kept.push({ label, url, at });
  }
  if (problems.length > 0) return { ok: false, problems };
  const data: Details = {
    id,
    slug: address,
    title: name,
    summary: short,
    description: long,
    status: status as ProjectStatus,
    featured: featured as boolean,
    demoUrl: demo,
    links: kept.map(({ label, url }) => ({ label, url })),
  };
  const item = parseItem("project", {
    slug: data.slug,
    title: data.title ?? data.slug,
    ...(data.summary === null ? {} : { summary: data.summary }),
    ...(data.description === null ? {} : { description: data.description }),
    status: data.status,
    order: 0,
    featured: data.featured,
    ...(data.demoUrl === null ? {} : { demoUrl: data.demoUrl }),
    topics: [],
    links: data.links,
  });
  if (item.ok) return { ok: true, data };
  return {
    ok: false,
    problems: item.problems.map(({ path, reason }) => {
      const [field, at, part] = path.split(".");
      const sent = field === "links" && at !== undefined ? kept[Number(at)]?.at : undefined;
      return worded({ path: sent === undefined ? path : `links.${sent}.${part}`, reason });
    }),
  };
}

export function syncSummary(done: {
  fetched: number;
  created: number;
  missing: number;
  skipped: number;
}): string {
  const parts = [done.created === 0 ? "nothing new" : `${done.created} new and switched off`];
  if (done.missing > 0) parts.push(`${done.missing} no longer public`);
  if (done.skipped > 0) parts.push(`${done.skipped} could not be read`);
  const noun = done.fetched === 1 ? "repository" : "repositories";
  return `Checked ${done.fetched} ${noun}: ${parts.join(", ")}.`;
}

const FAILURES: readonly (readonly [RegExp, string])[] = [
  [/^GitHub rate limit/, "GitHub is limiting requests. Wait an hour, then sync again."],
  [/^GitHub answered 404$/, "GitHub has no account by that name. Check the name and sync again."],
  [/^GitHub answered /, "GitHub refused the request. Try again in a few minutes."],
  [/^GitHub request failed/, "Could not reach GitHub. Check your connection, then sync again."],
  [
    /^GitHub listed no usable public/,
    "GitHub lists no public repositories for that name, so nothing was changed. Check the name.",
  ],
  [/^a newer sync completed/, "Another sync finished first, so this one changed nothing."],
];
const FAILED = "The sync failed and nothing was changed. Try again.";

/** The sync's own error text can hold an address, so only these fixed sentences are shown. */
export function syncFailure(error: string): string {
  return FAILURES.find(([pattern]) => pattern.test(error))?.[1] ?? FAILED;
}

type CardRow = {
  id: string;
  slug: string;
  hidden: boolean;
  featured: boolean;
  title_override: string | null;
  summary_override: string | null;
  description: string | null;
  public_status: string;
  demo_url: string | null;
  links: unknown;
  withdrawn: boolean;
  name: string | null;
  repo_description: string | null;
  language: string | null;
  visibility: string | null;
  version: string;
};

/**
 * The version of what the drawer edits. The switch and the order are left out, so using them
 * never makes an open drawer look changed somewhere else.
 */
const version = (sql: Tx | Connection["sql"]) =>
  sql`md5(jsonb_build_array(p.slug, p.title_override, p.summary_override, p.description,
    p.public_status, p.featured, p.demo_url, p.links)::text)`;

const storedLinks = (links: unknown) =>
  (Array.isArray(links) ? links : []).map((link: unknown) => {
    const { label, url } = (isObject(link) ? link : {}) as Record<string, unknown>;
    return { label: String(label ?? ""), url: String(url ?? "") };
  });

/**
 * Every project in site order as its card shows it. The state comes from the same reading of the
 * working copy that a release uses, so a card is never Live when visitors see something else.
 */
export async function readCards(connection: Connection): Promise<ProjectCard[]> {
  assert(connection.role === "owner_admin", "the project cards must be read as owner_admin");
  const { sql } = connection;
  const rows = await sql<CardRow[]>`
    select p.id::text as id, p.slug, p.hidden, p.featured, p.title_override, p.summary_override,
      p.description, p.public_status, p.demo_url, p.links, p.withdrawn_at is not null as withdrawn,
      r.name, r.description as repo_description, r.language,
      r.observed_visibility as visibility, ${version(sql)} as version
    from projects p left join repositories r on r.id = p.repository_id
    order by p.position, p.id`;
  const working = await readWorking(connection);
  const state = itemStates(
    "project",
    working.snapshots,
    await readLive(connection),
    working.problems,
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.title_override ?? row.name ?? row.slug,
    summary: row.summary_override ?? row.repo_description ?? "",
    language: row.language || null,
    shown: !row.hidden,
    blocked: blockedReason(row),
    state: state(row.id),
    problems: working.problems
      .filter((problem) => problem.kind === "project" && problem.id === row.id)
      .map(({ path, reason }) => `${labelOf(path)} ${reason}.`),
    repoName: row.name,
    repoSummary: row.repo_description ?? "",
    version: row.version,
    details: {
      slug: row.slug,
      title: row.title_override ?? "",
      summary: row.summary_override ?? "",
      description: row.description ?? "",
      status: row.public_status,
      featured: row.featured,
      demoUrl: row.demo_url ?? "",
      links: storedLinks(row.links),
    },
  }));
}

/** The name Sync now uses: GITHUB_LOGIN, else the owner of the repositories last synced. */
export async function syncLogin(
  connection: Connection,
  env: Record<string, string | undefined> = process.env,
): Promise<string> {
  const configured = defaultGithubLogin(env);
  if (configured) return configured;
  const [latest] = await connection.sql<{ owner: string }[]>`
    select owner from repositories where sync_batch_id is not null
    order by sync_batch_id desc, id limit 1`;
  return isGithubLogin(latest?.owner) ? latest.owner : "";
}

const audit = (tx: Tx, id: string, detail: object) =>
  tx`insert into audit_events (action, subject_type, subject_id, detail)
    values ('project.curate', 'project', ${id}, ${JSON.stringify(detail)}::text::jsonb)`;

async function show(tx: Tx, { id, shown }: { id: string; shown: boolean }) {
  const [row] = await tx<{ withdrawn: boolean; visibility: string | null }[]>`
    select p.withdrawn_at is not null as withdrawn, r.observed_visibility as visibility
    from projects p left join repositories r on r.id = p.repository_id
    where p.id = ${id} for update of p`;
  if (!row) return { status: "not_found" as const };
  const why = blockedReason(row);
  if (shown && why) {
    return { status: "invalid" as const, problems: [{ path: "", reason: REFUSED[why] }] };
  }
  const [saved] = await tx<{ version: string }[]>`
    update projects set hidden = ${!shown} where id = ${id} returning updated_at::text as version`;
  assert(saved !== undefined, "a locked project must still be there");
  await audit(tx, id, { hidden: !shown });
  return { status: "saved" as const, version: saved.version, value: {} };
}

async function move(tx: Tx, { id, by }: { id: string; by: -1 | 1 }) {
  await tx`select pg_advisory_xact_lock(${ORDER_LOCK})`;
  const rows = await tx<{ id: string; position: number }[]>`
    select id::text as id, position from projects order by position, projects.id for update`;
  const at = rows.findIndex((row) => row.id === id);
  if (at < 0) return { status: "not_found" as const };
  const ordered = [...rows];
  const other = ordered[at + by];
  if (other) {
    ordered[at + by] = ordered[at] as Placed;
    ordered[at] = other;
  }
  const changes = renumbered(ordered);
  if (changes.length > 0) {
    await tx`update projects p set position = c.position
      from jsonb_to_recordset(${JSON.stringify(changes)}::text::jsonb) as c(id bigint, position int)
      where p.id = c.id`;
    await audit(tx, id, { moved: by });
  }
  return { status: "saved" as const, version: "moved", value: {} };
}

async function edit(tx: Tx, data: Details, seen: string | null) {
  const [saved] = await tx<{ version: string }[]>`
    update projects p set slug = ${data.slug}, title_override = ${data.title},
      summary_override = ${data.summary}, description = ${data.description},
      public_status = ${data.status}, featured = ${data.featured}, demo_url = ${data.demoUrl},
      links = ${JSON.stringify(data.links)}::text::jsonb
    where p.id = ${data.id} and ${version(tx)} = ${seen}
    returning ${version(tx)} as version`;
  if (!saved) {
    const [current] = await tx<{ version: string }[]>`
      select ${version(tx)} as version from projects p where p.id = ${data.id}`;
    return current
      ? { status: "conflict" as const, version: current.version }
      : { status: "not_found" as const };
  }
  await audit(tx, data.id, { slug: data.slug, featured: data.featured });
  return { status: "saved" as const, version: saved.version, value: {} };
}

/**
 * The GitHub address the test stack may substitute. It is honoured only while
 * ADMIN_DEPLOY_ALLOW_LOOPBACK=1 and only for plain http on a loopback host.
 */
export function testGithubBase(env: Record<string, string | undefined>): string | undefined {
  const raw = env.ADMIN_GITHUB_API_BASE;
  if (!raw || env.ADMIN_DEPLOY_ALLOW_LOOPBACK !== "1") return undefined;
  const parsed = URL.parse(raw);
  return parsed?.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname)
    ? parsed.origin
    : undefined;
}

export type SyncAnswer = { ok: boolean; message: string; cards: ProjectCard[] | null };

/**
 * Runs one sync, or null when one is already running. The lock is held in the database on its own
 * connection, so a second tab or a second server cannot start another.
 */
export async function syncOnce(
  connection: Connection,
  login: string,
  baseUrl: string | undefined,
): Promise<SyncResult | null> {
  const lock = await connection.sql.reserve();
  try {
    const [taken] = await lock<{ got: boolean }[]>`
      select pg_try_advisory_lock(${SYNC_LOCK}) as got`;
    if (!taken?.got) return null;
    try {
      return await syncRepositories(connection, { login, baseUrl });
    } finally {
      await lock`select pg_advisory_unlock(${SYNC_LOCK})`;
    }
  } finally {
    lock.release();
  }
}

type Handler = (request: Request) => Promise<Response>;

export type ProjectPart = "show" | "move" | "details" | "sync";

/**
 * The four handlers of the projects screen. A saved answer also carries every card as it now
 * stands, read after the commit, and the search passages of hidden projects are removed first.
 */
export function projectRoutes({
  env = process.env,
  ...deps
}: ActionDeps & { env?: Record<string, string | undefined> } = {}): Record<ProjectPart, Handler> {
  const database = deps.database ?? withDatabase;
  const log = deps.log ?? console.error;

  async function cardsNow(): Promise<ProjectCard[] | null> {
    try {
      return await database(async (connection) => {
        await afterProjectSave(connection);
        return readCards(connection);
      });
    } catch (error) {
      log("the project cards could not be read", error);
      return null;
    }
  }

  const withCards =
    (handle: Handler): Handler =>
    async (request) => {
      const response = await handle(request);
      if (!response.ok) return response;
      const answer = (await response.json()) as object;
      return Response.json({ ...answer, value: { cards: await cardsNow() } });
    };

  const reply = (
    status: number,
    ok: boolean,
    message: string,
    cards: ProjectCard[] | null = null,
  ) => Response.json({ ok, message, cards } satisfies SyncAnswer, { status });

  const sync: Handler = async (request) => {
    if (request.headers.get("content-type") !== "application/json") {
      return reply(415, false, "Reload the page and try again.");
    }
    const body: unknown = await request.json().catch(() => null);
    const login = isObject(body) && typeof body.login === "string" ? body.login.trim() : "";
    if (!isGithubLogin(login)) {
      return reply(422, false, "Write your GitHub name: letters, numbers and single hyphens.");
    }
    try {
      const result = await database((c) => syncOnce(c, login, testGithubBase(env)));
      if (result === null) {
        return reply(409, false, "A sync is already running. Wait for it to finish.");
      }
      if (result.status === "failed") {
        log("sync failed", result.error);
        return reply(200, false, syncFailure(result.error), await cardsNow());
      }
      return reply(200, true, syncSummary(result), await cardsNow());
    } catch (error) {
      log("sync failed", error);
      return reply(500, false, FAILED);
    }
  };

  return {
    show: withCards(action({ parse: parseShow, save: show }, deps)),
    move: withCards(action({ parse: parseMove, save: move }, deps)),
    details: withCards(action({ parse: parseDetails, save: edit }, deps)),
    sync,
  };
}
