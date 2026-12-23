import { createHash } from "node:crypto";
import type { Rebuild } from "@myblog/ui/admin/MakeLive";
import type { KeyItem, VercelProjects, VercelView } from "@myblog/ui/admin/VercelSetup";
import { action, type Parsed, type SaveOutcome } from "./action.ts";
import {
  ago,
  connectionStore,
  connectionsFile,
  contentRoot,
  noDatabase,
  type Sent,
  type Site,
} from "./connections.ts";
import { SENT } from "./site-env.ts";
import { readSources, type SiteValue, siteValues } from "./site-values.ts";
import { type Failure, type Variable, vercelApi } from "./vercel-api.ts";

type Env = Readonly<Record<string, string | undefined>>;

const PAGE_TIMEOUT_MS = 4000;
export const REBUILD_DEADLINE_MS = 6000;
const NAMES: ReadonlySet<string> = new Set(SENT.map((variable) => variable.name));
const NO_TOKEN = "Save a Vercel access token first.";
const NO_PROJECT = "Choose your project first.";
const RELOAD = "The request could not be read. Reload the page and try again.";
const WHY: Readonly<Record<Failure, string>> = {
  refused: "Vercel refused the access token.",
  unreachable: "Vercel could not be reached.",
  limited: "Vercel is limiting requests. Try again in a minute.",
  unexpected: "Vercel gave an unexpected answer.",
};

class Refused extends Error {}

const store = (env: Env) => connectionStore(connectionsFile(env));
const print = (name: string, value: string) =>
  createHash("sha256").update(`${name}\0${value}`).digest("hex");

async function token(env: Env) {
  const kept = await store(env).vercel();
  if (!kept) throw new Refused(NO_TOKEN);
  return { ...kept, api: vercelApi(kept.key, env) };
}

async function chosen(env: Env) {
  const kept = await token(env);
  if (!kept.site) throw new Refused(NO_PROJECT);
  return { ...kept, site: kept.site };
}

function unwrap<T>(answer: { ok: true; body: T } | { ok: false; failure: Failure }): T {
  if (!answer.ok) throw new Refused(WHY[answer.failure]);
  return answer.body;
}

async function values(env: Env): Promise<SiteValue[]> {
  const keys = store(env);
  const [vercel, github, anthropic] = await Promise.all(
    (["vercel", "github", "anthropic"] as const).map(async (name) => (await keys.use(name))?.key),
  );
  const root = contentRoot(env, process.cwd());
  return siteValues(await readSources(root, { vercel, github, anthropic }, env));
}

/** What would happen to one variable, judged against what the project holds now. */
function judge(value: SiteValue, remote: readonly Variable[], sent: Site["sent"]): KeyItem {
  const { name, secret } = value;
  const item = { name, secret, reason: null };
  if (value.state !== "ready") {
    const status = value.state === "absent" ? "absent" : "blocked";
    return { ...item, status, reason: value.reason };
  }
  const found = remote.find((one) => one.key === name && one.target.includes("production"));
  if (!found) return { ...item, status: "send" };
  if (found.target.length > 1) {
    const reason = "Vercel shares it with preview or development builds. Change it in Vercel.";
    return { ...item, status: "blocked", reason };
  }
  const last = sent[name];
  const unchanged =
    last?.id === found.id &&
    last.updatedAt === found.updatedAt &&
    last.print === print(name, value.value) &&
    (!secret || found.type === "sensitive");
  return { ...item, status: unchanged ? "same" : "send" };
}

async function plan(env: Env) {
  const kept = await chosen(env);
  const [all, remote] = await Promise.all([values(env), kept.api.variables(kept.site.project)]);
  const held = unwrap(remote);
  const items = all.map((value) => judge(value, held, kept.site.sent));
  return { kept, all, items };
}

async function send(env: Env, names: ReadonlySet<string>): Promise<KeyItem[]> {
  const { kept, all, items } = await plan(env);
  const { api, site } = kept;
  const sent = new Map<string, string>();
  let stopped = false;
  const done: KeyItem[] = [];
  for (const item of items) {
    const value = all.find((one) => one.name === item.name);
    if (item.status !== "send" || !names.has(item.name) || value?.state !== "ready") {
      done.push(item);
      continue;
    }
    if (stopped) {
      done.push({ ...item, status: "failed", reason: "Not tried. Send again." });
      continue;
    }
    const type = item.secret ? "sensitive" : "encrypted";
    const answer = await api.setVariable(site.project, {
      key: item.name,
      value: value.value,
      type,
    });
    if (!answer.ok) {
      stopped = answer.failure !== "unexpected";
      done.push({ ...item, status: "failed", reason: WHY[answer.failure] });
    } else if (answer.body.code !== null) {
      const reason = `Vercel refused it (${answer.body.code}).`;
      done.push({ ...item, status: "failed", reason });
    } else {
      sent.set(item.name, print(item.name, value.value));
      done.push({ ...item, status: "sent" });
    }
  }
  if (sent.size > 0) await note(env, kept, sent);
  return done;
}

/** Keeps what was sent, so the next send can tell that nothing has changed since. */
async function note(
  env: Env,
  kept: Awaited<ReturnType<typeof chosen>>,
  sent: ReadonlyMap<string, string>,
): Promise<void> {
  const remote = await kept.api.variables(kept.site.project);
  if (!remote.ok) return;
  const records: Record<string, Sent> = {};
  for (const [name, printed] of sent) {
    const found = remote.body.find((one) => one.key === name && one.target.includes("production"));
    if (found) records[name] = { print: printed, id: found.id, updatedAt: found.updatedAt };
  }
  await store(env).remember(kept.id, kept.site.project.id, records);
}

/**
 * Asks Vercel to build the chosen project again. It never throws: a release is already made when
 * this runs, so a failure is an answer and not an error.
 */
export async function rebuildSite(
  env: Env = process.env,
  deadlineMs = REBUILD_DEADLINE_MS,
): Promise<Rebuild> {
  try {
    const kept = await store(env).vercel();
    if (!kept?.site) return "not_connected";
    const api = vercelApi(kept.key, env, deadlineMs, AbortSignal.timeout(deadlineMs));
    const repository = await api.repository(kept.site.project);
    if (repository.ok && repository.body) {
      const asked = await api.deploy(kept.site.project, repository.body);
      if (asked.ok) return "requested";
    }
    console.error("rebuild: Vercel did not start a new build");
    return "failed";
  } catch {
    console.error("rebuild: the saved Vercel key could not be used");
    return "failed";
  }
}

const STATES: Readonly<Record<string, string>> = {
  READY: "Ready",
  ERROR: "Failed",
  CANCELED: "Cancelled",
  BLOCKED: "Blocked",
  QUEUED: "Waiting",
  INITIALIZING: "Building",
  BUILDING: "Building",
};

const took = (milliseconds: number) => {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes === 0 ? `${seconds} s` : `${minutes} min ${seconds % 60} s`;
};

/** The chosen project and a line about its newest production build, for the card. */
export async function lastBuild(env: Env = process.env, now = new Date()): Promise<VercelView> {
  const kept = await store(env)
    .vercel()
    .catch(() => null);
  if (!kept?.site) return { project: null, build: null };
  const { project } = kept.site;
  const api = vercelApi(kept.key, env, PAGE_TIMEOUT_MS);
  const answer = await api.lastDeployment(project);
  if (!answer.ok) return { project: project.name, build: "Not known" };
  const last = answer.body;
  if (!last) return { project: project.name, build: "None yet" };
  const state = STATES[last.state] ?? "Not known";
  const timed = state === "Ready" && last.ready !== null && last.buildingAt !== null;
  const length = timed ? ` in ${took((last.ready ?? 0) - (last.buildingAt ?? 0))}` : "";
  const when = last.created > 0 ? `, ${ago(new Date(last.created), now)}` : "";
  return { project: project.name, build: `${state}${length}${when}` };
}

const invalid = (reason: string) => ({
  ok: false as const,
  problems: [{ path: "", reason }],
});

function fields<T>(
  value: unknown,
  wanted: readonly string[],
  read: (object: Record<string, unknown>) => T | null,
): Parsed<T> {
  if (typeof value !== "object" || value === null) return invalid(RELOAD);
  const keys = Object.keys(value);
  if (keys.length !== wanted.length || !wanted.every((key) => keys.includes(key))) {
    return invalid(RELOAD);
  }
  const data = read(value as Record<string, unknown>);
  return data === null ? invalid(RELOAD) : { ok: true, data };
}

const nothing = (value: unknown) => fields(value, [], () => true);

const parseChoice = (value: unknown) =>
  fields(value, ["projectId", "teamId"], ({ projectId, teamId }) =>
    typeof projectId === "string" && (teamId === null || typeof teamId === "string")
      ? { projectId, teamId }
      : null,
  );

const parseNames = (value: unknown) =>
  fields(value, ["names"], ({ names }) =>
    Array.isArray(names) && names.length <= NAMES.size && names.every((name) => NAMES.has(name))
      ? new Set(names as string[])
      : null,
  );

/** The Settings handlers for Vercel. No answer of theirs holds a key or a value. */
export function vercelRoutes({ env = process.env as Env } = {}) {
  const route = <T, V>(parse: (value: unknown) => Parsed<T>, run: (data: T) => Promise<V>) =>
    action<T, V>(
      {
        parse,
        maxBytes: 4096,
        async save(_tx, data): Promise<SaveOutcome<V>> {
          try {
            return { status: "saved", version: "kept", value: await run(data) };
          } catch (error) {
            if (!(error instanceof Error) || !(error instanceof Refused)) throw error;
            return { status: "invalid", problems: invalid(error.message).problems };
          }
        },
      },
      { database: noDatabase, log: (message) => console.error(message) },
    );

  return {
    "vercel-projects": route(nothing, async (): Promise<VercelProjects> => {
      const kept = await token(env);
      const projects = unwrap(await kept.api.projects());
      return { projects, chosen: kept.site?.project.id ?? null };
    }),
    "vercel-choose": route(parseChoice, async ({ projectId, teamId }) => {
      const kept = await token(env);
      const found = unwrap(await kept.api.projects()).find(
        (project) => project.id === projectId && project.teamId === teamId,
      );
      if (!found) throw new Refused("That project is not one this token can see.");
      if (!(await store(env).choose(kept.id, found))) throw new Refused(RELOAD);
      return lastBuild(env);
    }),
    "vercel-plan": route(nothing, async () => ({ items: (await plan(env)).items })),
    "vercel-send": route(parseNames, async (names) => ({ items: await send(env, names) })),
    "vercel-rebuild": route(nothing, async () => ({ rebuild: await rebuildSite(env) })),
  };
}
