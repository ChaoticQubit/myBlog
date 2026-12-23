import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { BackupOutcome } from "@myblog/db/backup-queue";
import type { Connection } from "@myblog/db/client";
import { diff, type ItemProblem, itemKey, titleOf } from "@myblog/site/diff";
import { FEATURE_IDS, FEATURES, type Features } from "@myblog/site/features";
import type { ItemKind, Snapshot } from "@myblog/site/kinds";
import { readLive, stateAfter, UnreadableItem } from "@myblog/site/live";
import { parseItem } from "@myblog/site/parse";
import { type Embed, embedPassages } from "@myblog/site/passage-store";
import { listReleases, release, rollback } from "@myblog/site/release";
import { validateRelease } from "@myblog/site/validate";
import { readWorking } from "@myblog/site/working";
import type {
  BackLine,
  BackPlan,
  Issue,
  Mark,
  Past,
  Rebuild,
  Review,
  ReviewChange,
  Search,
  Shipped,
} from "@myblog/ui/admin/MakeLive";
import type postgres from "postgres";
import { EMBED_VERSION } from "../../../packages/search/src/embed.ts";
import { command, type Parsed, type SaveOutcome } from "./action.ts";
import { backUp } from "./backup.ts";
import { type Database, withDatabase } from "./database.ts";
import type { Env } from "./target.ts";
import { rebuildSite } from "./vercel.ts";

const PLACES: Record<ItemKind, { area: string; href: string | null }> = {
  article: { area: "Writing", href: "/writing" },
  unfinished: { area: "Unfinished", href: "/unfinished" },
  project: { area: "Projects", href: "/projects" },
  shelf: { area: "Shelf", href: "/shelf" },
  resume: { area: "About you", href: "/about" },
  resume_pdf: { area: "About you", href: "/about" },
  profile: { area: "About you", href: "/about" },
  contact: { area: "About you", href: "/about" },
  fact: { area: "Persona", href: "/persona" },
  voice: { area: "Persona", href: "/persona" },
  asset: { area: "Images", href: "/images" },
  page: { area: "Pages", href: null },
  site: { area: "Settings", href: "/settings" },
};

const FIELDS: Readonly<Record<string, string>> = {
  body: "The text",
  slug: "The address",
  url: "The link",
  notes: "A note",
  sources: "A source",
  updates: "An update",
};

const HISTORY = 30;
const COUNT_TIMEOUT_MS = 3000;
const EMBED_TRIES = 2;
const EMBED_TIMEOUT_MS = 8000;
const EMBED_DEADLINE_MS = 20_000;
const MAX_PICKED = 5000;
const TOKEN = /^[0-9a-f]{64}$/;
const RELEASE_ID = /^[1-9][0-9]{0,17}$/;
const LOST_LIVE =
  "Its copy on your public site can no longer be read, so nothing new can go live. Go back to an earlier version.";

type Held = ReadonlyMap<string, { revoked: boolean }>;

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/**
 * Every row the working copy still has, public or not, so hidden is told apart from removed.
 */
async function readHeld(sql: postgres.ISql): Promise<Held> {
  const rows = await sql<{ kind: ItemKind; id: string; revoked: boolean }[]>`
    select 'article' as kind, id::text as id, false as revoked from articles
    union all select 'unfinished', id::text, false from notes_unfinished
    union all select 'project', id::text, false from projects
    union all select 'shelf', id::text, false from media_entries
    union all select 'resume', id::text, false from resume_entries
    union all select distinct 'resume_pdf', 'resume_pdf', false from resume_pdfs
    union all select 'profile', 'profile', false from profile
    union all select 'contact', id::text, false from contact_links
    union all select 'fact', id::text, revoked_at is not null from persona_facts
    union all select distinct 'voice', 'voice', false from persona_versions
    union all select 'page', slug, false from pages`;
  return new Map(rows.map((row) => [itemKey(row), row]));
}

async function liveReleaseId(connection: Connection): Promise<string | null> {
  const [row] = await connection.sql<{ id: string }[]>`select id::text as id from public_release`;
  return row?.id ?? null;
}

async function compare(connection: Connection) {
  const working = await readWorking(connection);
  const live = await readLive(connection);
  return { working, live, changes: diff(working.snapshots, live, working.problems) };
}

async function readState(connection: Connection) {
  const releaseId = await liveReleaseId(connection);
  const state = await compare(connection);
  const token = digest([
    releaseId,
    state.changes.map((change) => [
      itemKey(change),
      change.before?.hash ?? null,
      change.after?.data ?? null,
    ]),
  ]);
  return { ...state, releaseId, token };
}

type State = Awaited<ReturnType<typeof readState>>;

const featuresOf = (data: object) => (data as { features: Features }).features;

function switched(from: object, to: object) {
  const before = featuresOf(from);
  const after = featuresOf(to);
  return {
    on: FEATURE_IDS.filter((id) => !before[id] && after[id]),
    off: FEATURE_IDS.filter((id) => before[id] && !after[id]),
  };
}

function switchWords({ on, off }: ReturnType<typeof switched>): string {
  return [
    ["Turned on", on],
    ["Turned off", off],
  ]
    .flatMap(([word, ids]) => {
      const names = (ids as typeof on).map((id) => FEATURES[id].title);
      return names.length === 0 ? [] : [`${word as string}: ${names.join(", ")}.`];
    })
    .join(" ");
}

const withdrawn = (kind: ItemKind, data: object | null | undefined) =>
  kind === "article" && (data as { state?: string } | null | undefined)?.state === "withdrawn";

function viewOf(change: State["changes"][number], held: Held): ReviewChange {
  const key = itemKey(change);
  const { kind, before, after } = change;
  const view: ReviewChange = {
    key,
    title: change.title,
    area: PLACES[kind].area,
    happened: change.change,
    urgent: false,
  };
  if (kind === "site" && before && after) {
    const moved = switched(before.data, after.data);
    const all = [...moved.on, ...moved.off];
    if (all.length === 0) return view;
    const { features: _was, ...rest } = before.data as { features: Features };
    const { features: _is, ...next } = after.data as { features: Features };
    const other = digest(rest) !== digest(next);
    const [only] = all;
    const title = all.length === 1 && !other && only ? FEATURES[only].title : view.title;
    const detail = `${switchWords(moved)}${other ? " Other settings changed too." : ""}`;
    return { ...view, title, happened: "switched", detail };
  }
  if (after && withdrawn(kind, after.data)) {
    if (!before)
      return { ...view, detail: "Withdrawn. None of its text goes to your public site." };
    const detail = "Withdrawn. Its text leaves your public site.";
    return { ...view, happened: "private", detail };
  }
  const row = after === null ? held.get(key) : undefined;
  if (!row) return view;
  if (!row.revoked) return { ...view, happened: "private" };
  const detail = "You withdrew this fact. The chat keeps saying it until you make this live.";
  return { ...view, happened: "private", urgent: true, detail };
}

function fieldWords(path: string): string {
  const name =
    path
      .replace(/^site_[a-z]+\.?/, "")
      .split(/[.[]/)
      .at(0) ?? "";
  if (name === "") return "It";
  const spaced = name.replace(/([A-Z])/g, " $1").toLowerCase();
  return FIELDS[name] ?? `${spaced.charAt(0).toUpperCase()}${spaced.slice(1)}`;
}

/**
 * A parser or release reason as a sentence that stands under the item's name.
 */
function sentenceOf({ kind, path, reason }: ItemProblem): string {
  if (kind === "site" && reason === "must be an object") return "It is not filled in yet.";
  const plain = reason.replace(/image [0-9a-f]{8}-[0-9a-f-]{27},/, "an image");
  if (
    /^(uses|links|points|claims|has more|is missing|is a second|is stored|did|cites)/.test(plain)
  ) {
    return `It ${plain}`;
  }
  if (plain.startsWith('"')) return plain;
  if (plain.startsWith("its ")) return `I${plain.slice(1)}`;
  return `${fieldWords(path)} ${plain}${plain.endsWith(".") ? "" : "."}`;
}

/** Where an item is edited. An essay that still exists has a page of its own. */
const screenOf = (kind: ItemKind, id: string): string | null =>
  kind === "article" ? `/writing/${id}` : PLACES[kind].href;

const issueOf = (problem: ItemProblem): Issue => ({
  title: problem.title,
  sentence: sentenceOf(problem),
  href: screenOf(problem.kind, problem.id),
});

function unreadableIssues(problems: readonly ItemProblem[]): Issue[] {
  const issues = new Map<string, Issue>();
  for (const problem of problems) {
    const issue = issueOf(problem);
    const earlier = issues.get(itemKey(problem));
    if (earlier) earlier.sentence = `${earlier.sentence} ${issue.sentence}`;
    else issues.set(itemKey(problem), issue);
  }
  return [...issues.values()];
}

const lostLive = ({ title }: UnreadableItem): Issue => ({
  title,
  sentence: LOST_LIVE,
  href: "/live#earlier",
});

async function searchBehind(connection: Connection): Promise<boolean> {
  const rows = await connection.sql`
    select 1 from live_items l
    join snapshot_passages p on p.hash = l.hash
    where p.embedding is null or p.embedding_version is distinct from ${EMBED_VERSION}
    limit 1`;
  return rows.length > 0;
}

export async function readReview(connection: Connection): Promise<Review> {
  const behind = await searchBehind(connection);
  let state: State;
  try {
    state = await readState(connection);
  } catch (error) {
    if (!(error instanceof UnreadableItem)) throw error;
    const blockers = [lostLive(error)];
    const none = { changes: [], unreadable: [] };
    return { token: "", everReleased: true, searchBehind: behind, blockers, ...none };
  }
  const { changes, live, working, releaseId, token } = state;
  const held = await readHeld(connection.sql);
  return {
    token,
    everReleased: releaseId !== null,
    searchBehind: behind,
    changes: changes.map((change) => viewOf(change, held)),
    unreadable: unreadableIssues(working.problems),
    blockers: changes.length === 0 ? [] : validateRelease(stateAfter(live, changes)).map(issueOf),
  };
}

/**
 * How many changes are waiting, or null when that cannot be read in time. Never throws.
 */
export async function countWaiting(
  database: Database = withDatabase,
  timeoutMs = COUNT_TIMEOUT_MS,
): Promise<number | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  try {
    const counted = database(async (c) => (await compare(c)).changes.length);
    return await Promise.race([counted, late]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function readHistory(connection: Connection): Promise<Past[]> {
  const releases = await listReleases(connection, HISTORY);
  const liveId = await liveReleaseId(connection);
  return releases.map(({ id, state, runAt, appliedAt, changes }) => ({
    id,
    when: appliedAt ?? runAt,
    state:
      state === "applied"
        ? id === liveId
          ? "live"
          : "earlier"
        : state === "scheduled"
          ? "waiting"
          : "refused",
    changes: changes.map(({ title, change }) => ({ title, happened: change })),
  }));
}

type Moved = {
  readonly kind: ItemKind;
  readonly id: string;
  readonly before: string | null;
  readonly after: string | null;
  readonly now: object | null;
  readonly next: object | null;
};

type Today = {
  readonly working: ReadonlyMap<string, Snapshot>;
  readonly unreadable: ReadonlySet<string>;
  readonly rows: Held;
};

function markOf({ kind, next }: Moved, key: string, today: Today): Mark | null {
  if (next === null || withdrawn(kind, next)) return null;
  const held = today.working.get(key);
  if (held) {
    if (withdrawn(kind, held.data)) return "withdrawn";
    return kind === "site" && switched(held.data, next).on.length > 0 ? "off" : null;
  }
  if (today.unreadable.has(key)) return null;
  const row = today.rows.get(key);
  if (!row) return "gone";
  return row.revoked ? "withdrawn" : "private";
}

/**
 * One thing going back would move, told against what the working copy holds today.
 */
export function backLine(moved: Moved, today: Today): BackLine {
  const { kind, id, before, after, now, next } = moved;
  assert(before !== after, "a line of the go-back list moves nothing");
  const key = itemKey(moved);
  const textFree = withdrawn(kind, next);
  const named = (textFree ? (now ?? next) : (next ?? now)) as object;
  const effect =
    now === null || (withdrawn(kind, now) && !textFree)
      ? "returns"
      : next === null || (textFree && !withdrawn(kind, now))
        ? "leaves"
        : "changes";
  const detail = kind === "site" && now && next ? switchWords(switched(now, next)) : "";
  return {
    key,
    title: titleOf(kind, id, named),
    area: PLACES[kind].area,
    effect,
    ...(detail === "" ? {} : { detail }),
    mark: markOf(moved, key, today),
  };
}

/**
 * What going back to release `to` would change, read the way rollback() reads it, or null when
 * that release never went live. The token changes whenever the list would.
 */
export async function readBackPlan(connection: Connection, to: string): Promise<BackPlan | null> {
  if (!RELEASE_ID.test(to)) return null;
  const releaseId = await liveReleaseId(connection);
  const read = await connection.sql.begin(
    "isolation level repeatable read read only",
    async (sql) => {
      const [target] = await sql<{ order: string; when: string }[]>`
      select applied_order as order,
        to_char(applied_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as when
      from releases where id = ${to} and state = 'applied'`;
      if (!target) return null;
      const moved = await sql<Moved[]>`
      with then_live as (
        select distinct on (i.kind, i.item_id) i.kind, i.item_id, i.after_hash as hash
        from release_items i
        join releases r on r.id = i.release_id
        where r.applied_order <= ${target.order}
        order by i.kind, i.item_id, r.applied_order desc
      ), moved as (
        select kind, item_id, l.hash as before, t.hash as after
        from live_items l
        full join then_live t using (kind, item_id)
        where l.hash is distinct from t.hash
      )
      select m.kind, m.item_id as id, m.before, m.after, b.data as now, a.data as next
      from moved m
      left join snapshots b on b.hash = m.before
      left join snapshots a on a.hash = m.after
      order by m.kind, m.item_id`;
      return { when: target.when, moved: [...moved], rows: await readHeld(sql) };
    },
  );
  if (!read) return null;
  const working = await readWorking(connection);
  const today: Today = {
    working: new Map(working.snapshots.map((item) => [itemKey(item), item])),
    unreadable: new Set(working.problems.map(itemKey)),
    rows: read.rows,
  };
  const lines = read.moved.map((moved) => backLine(moved, today));
  const blockers = read.moved.flatMap(({ kind, id, next }) => {
    if (next === null) return [];
    const parsed = parseItem(kind, next);
    if (parsed.ok) return [];
    const title = titleOf(kind, id, next);
    const sentence = "Its old copy can no longer be read.";
    const there = today.working.has(itemKey({ kind, id }));
    return [{ title, sentence, href: there ? screenOf(kind, id) : PLACES[kind].href }];
  });
  const token = digest([
    releaseId,
    read.moved.map(({ before, after }) => [before, after]),
    lines.map(({ key, mark }) => [key, mark]),
  ]);
  return { id: to, when: read.when, token, lines, blockers };
}

/**
 * The one door to the public site's rebuild.
 */
export async function requestRebuild(): Promise<Rebuild> {
  return rebuildSite();
}

export type LiveDeps = {
  database?: Database;
  embed?: Embed;
  rebuild?: () => Promise<Rebuild>;
  backup?: () => Promise<BackupOutcome>;
  env?: Env;
  log?: (message: string, detail: unknown) => void;
  embedDeadlineMs?: number;
};

const refusal = <T>(reason: string): Parsed<T> => ({
  ok: false,
  problems: [{ path: "", reason }],
});

const NO_BACKUP: Readonly<Record<Exclude<BackupOutcome, "done">, string>> = {
  failed: "Nothing was made live. A backup could not be made first, so try again.",
  not_running:
    "Nothing was made live. The backup service is not running, so no backup could be made first.",
};

const unbacked = <V>(outcome: Exclude<BackupOutcome, "done">): SaveOutcome<V> => ({
  status: "invalid",
  problems: [
    { path: "", reason: NO_BACKUP[outcome], title: "No backup", href: "/settings/data" } as {
      path: string;
      reason: string;
    },
  ],
});

const UNSENT = "The request could not be read. Reload the page and try again.";

const fields = (value: unknown) => (value ?? {}) as Record<string, unknown>;

function parsePick(value: unknown): Parsed<{ token: string; keys: ReadonlySet<string> }> {
  const { token, keys } = fields(value);
  if (typeof token !== "string" || !TOKEN.test(token)) return refusal(UNSENT);
  if (!Array.isArray(keys) || keys.length > MAX_PICKED) return refusal(UNSENT);
  if (!keys.every((key) => typeof key === "string")) return refusal(UNSENT);
  if (keys.length === 0) return refusal("Pick at least one change.");
  return { ok: true, data: { token, keys: new Set(keys as string[]) } };
}

function parseBack(value: unknown): Parsed<{ id: string; token: string }> {
  const { id, token, confirmed } = fields(value);
  if (typeof id !== "string" || !RELEASE_ID.test(id)) return refusal(UNSENT);
  if (typeof token !== "string" || !TOKEN.test(token)) return refusal(UNSENT);
  if (confirmed !== true) return refusal("Tick the box that says you want to go back.");
  return { ok: true, data: { id, token } };
}

type Sent = Shipped & { previous: string | null };

const stale = <V>(token: string): SaveOutcome<V> => ({ status: "conflict", version: token });

const refused = <V>(problems: readonly ItemProblem[]): SaveOutcome<V> => ({
  status: "invalid",
  problems: problems.map((problem) => {
    const { title, sentence, href } = issueOf(problem);
    return { path: itemKey(problem), reason: sentence, title, href };
  }),
});

/**
 * The handlers of /live: the review, making picked changes live, going back, search again.
 */
export function liveRoutes({
  database = withDatabase,
  embed,
  rebuild = requestRebuild,
  backup = backUp,
  env = process.env,
  log = console.error,
  embedDeadlineMs = EMBED_DEADLINE_MS,
}: LiveDeps = {}) {
  const options = {
    url: env.EMBED_URL ?? "",
    secret: env.EMBED_SECRET ?? "",
    timeoutMs: EMBED_TIMEOUT_MS,
    embed,
  };

  async function embedRetried(): Promise<Search> {
    for (let attempt = 0; attempt < EMBED_TRIES; attempt++) {
      try {
        const done = await database((c) => embedPassages(c.sql, options));
        if (done.missing === 0) return "done";
        log("search is behind", done.failure);
      } catch (error) {
        log("embedding failed", error instanceof Error ? error.message : String(error));
      }
    }
    return "behind";
  }

  async function catchUp(): Promise<Search> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<Search>((resolve) => {
      timer = setTimeout(() => resolve("behind"), embedDeadlineMs);
    });
    try {
      return await Promise.race([embedRetried(), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function shipped(id: string, count: number, previous: string | null) {
    const rebuilt = await rebuild().catch((): Rebuild => "failed");
    const value: Sent = { count, rebuild: rebuilt, search: await catchUp(), previous };
    return { status: "saved", version: id, value } as const;
  }

  const deps = { database, log };

  return {
    rebuild: command<null, { rebuild: Rebuild }>(
      {
        parse: () => ({ ok: true, data: null }),
        run: async () => ({
          status: "saved",
          version: "rebuild",
          value: { rebuild: await rebuild().catch((): Rebuild => "failed") },
        }),
      },
      deps,
    ),

    async review(): Promise<Response> {
      try {
        const review = await database(readReview);
        return Response.json({ status: "ok", review });
      } catch (error) {
        const id = randomUUID();
        log(`reading the review failed (${id})`, error instanceof Error ? error.message : error);
        return Response.json({ status: "unexpected", id }, { status: 500 });
      }
    },

    release: command<{ token: string; keys: ReadonlySet<string> }, Sent>(
      {
        parse: parsePick,
        async run(connection, { token, keys }) {
          let state: State;
          try {
            state = await readState(connection);
          } catch (error) {
            if (!(error instanceof UnreadableItem)) throw error;
            const problems = [{ path: "", reason: LOST_LIVE, ...lostLive(error) }];
            return { status: "invalid", problems };
          }
          if (state.token !== token) return stale(state.token);
          const picked = state.changes.filter((change) => keys.has(itemKey(change)));
          if (picked.length !== keys.size) return stale(state.token);
          const backedUp = await backup();
          if (backedUp !== "done") return unbacked(backedUp);
          const result = await release(connection, picked, null);
          if (result.ok) return shipped(result.id, picked.length, state.releaseId);
          return result.reason === "invalid" ? refused(result.problems) : stale(state.token);
        },
      },
      deps,
    ),

    back: command<{ id: string; token: string }, Sent>(
      {
        parse: parseBack,
        async run(connection, { id, token }) {
          const plan = await readBackPlan(connection, id);
          if (!plan) return { status: "not_found" };
          if (plan.token !== token) return stale(plan.token);
          if (plan.blockers.length > 0) {
            const problems = plan.blockers.map((issue) => ({
              path: "",
              reason: issue.sentence,
              ...issue,
            }));
            return { status: "invalid", problems };
          }
          const backedUp = await backup();
          if (backedUp !== "done") return unbacked(backedUp);
          const previous = await liveReleaseId(connection);
          const result = await rollback(connection, id);
          if (result.ok) return shipped(result.id, plan.lines.length, previous);
          return result.reason === "unreadable" ? refused(result.problems) : stale(plan.token);
        },
      },
      deps,
    ),

    search: command<null, { search: Search }>(
      {
        parse: () => ({ ok: true, data: null }),
        run: async () => ({
          status: "saved",
          version: "search",
          value: { search: await catchUp() },
        }),
      },
      deps,
    ),
  };
}
