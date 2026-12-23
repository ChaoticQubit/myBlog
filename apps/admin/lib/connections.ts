import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import * as files from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { Connection } from "@myblog/db/client";
import { type HostedSecrets, isHostedSecrets, parseAddress } from "@myblog/db/hosted";
import { askJob, readState, VERBS, type Verb } from "@myblog/db/hosted-state";
import type {
  ConnectionsView,
  KeyState,
  Service,
  TestResult,
} from "@myblog/ui/admin/ConnectionsScreen";
import type { HostedView } from "@myblog/ui/admin/SupabaseSetup";
import type { Problem } from "@myblog/ui/admin/useSave";
import { action, type Parsed, type SaveOutcome } from "./action.ts";
import { lastBackupAt } from "./backup.ts";
import { type Database, withDatabase } from "./database.ts";
import { syncLogin } from "./project-cards.ts";
import { type Project, vercelBase } from "./vercel-api.ts";

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export type Sent = { print: string; id: string; updatedAt: number };
export type Site = { project: Project; sent: Record<string, Sent> };
type Kept = {
  id: string;
  key: string;
  test: { result: TestResult; at: string } | null;
  site?: Site;
};
type Stored = {
  version: 1;
  services: Partial<Record<Service, Kept>>;
  hosted?: HostedSecrets;
};
type Env = Record<string, string | undefined>;

const SERVICES: readonly Service[] = ["vercel", "github", "anthropic"];
const RESULTS: readonly TestResult[] = ["works", "refused", "unreachable", "unexpected"];
const KEY = /^[\x21-\x7e]{16,512}$/;
const MAX_FILE = 64 * 1024;
const MAX_ANSWER = 256 * 1024;
const TIMEOUT_MS = 5000;
const LEFTOVER = /^\.connections-.*\.tmp$/;

const NAME = "secrets/connections.json";
const UNREADABLE = `${NAME} cannot be read. Make it a normal file you can read, or move it aside and add your keys again.`;
const BROKEN = `${NAME} is damaged. Move it aside, then add your keys again.`;
const TOO_OPEN = `${NAME} is open to more than its owner. Run: chmod 600 ${NAME}, then reload.`;

class Unusable extends Error {}

/** The repository folder: ADMIN_CONTENT_ROOT when a test names one, else two levels up. */
export const contentRoot = (env: Env, cwd: string): string =>
  env.ADMIN_CONTENT_ROOT || resolve(cwd, "../..");

/** The one file that holds the keys, under the same repository folder the content uses. */
export function connectionsFile(env: Env = process.env, cwd: string = process.cwd()): string {
  return join(contentRoot(env, cwd), "secrets", "connections.json");
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasExactly = (value: unknown, keys: readonly string[]): value is Record<string, unknown> =>
  isObject(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));

const isService = (value: unknown): value is Service => SERVICES.includes(value as Service);
const isKey = (value: unknown): value is string => typeof value === "string" && KEY.test(value);

function isTest(value: unknown): boolean {
  if (value === null) return true;
  return (
    hasExactly(value, ["result", "at"]) &&
    RESULTS.includes(value.result as TestResult) &&
    typeof value.at === "string" &&
    !Number.isNaN(Date.parse(value.at))
  );
}

const isSent = (value: unknown): boolean =>
  hasExactly(value, ["print", "id", "updatedAt"]) &&
  typeof value.print === "string" &&
  typeof value.id === "string" &&
  typeof value.updatedAt === "number";

const isText = (value: unknown) => typeof value === "string";

function isSite(value: unknown): boolean {
  if (!hasExactly(value, ["project", "sent"]) || !isObject(value.sent)) return false;
  const { project, sent } = value;
  return (
    hasExactly(project, ["id", "teamId", "name", "team"]) &&
    isText(project.id) &&
    isText(project.name) &&
    (project.teamId === null || isText(project.teamId)) &&
    (project.team === null || isText(project.team)) &&
    Object.values(sent).every(isSent)
  );
}

function isKept(service: string, kept: unknown): boolean {
  if (!isObject(kept)) return false;
  const chosen = service === "vercel" && Object.hasOwn(kept, "site");
  if (chosen && !isSite(kept.site)) return false;
  return (
    hasExactly(kept, ["id", "key", "test", ...(chosen ? ["site"] : [])]) &&
    typeof kept.id === "string" &&
    isKey(kept.key) &&
    isTest(kept.test)
  );
}

function isStored(value: unknown): value is Stored {
  const held = isObject(value) && Object.hasOwn(value, "hosted");
  if (!hasExactly(value, ["version", "services", ...(held ? ["hosted"] : [])])) return false;
  if (value.version !== 1 || !isObject(value.services)) return false;
  if (held && !isHostedSecrets(value.hosted)) return false;
  return Object.entries(value.services).every(
    ([service, kept]) => isService(service) && isKept(service, kept),
  );
}

async function load(path: string): Promise<Stored> {
  let info: Awaited<ReturnType<typeof files.lstat>>;
  try {
    info = await files.lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, services: {} };
    throw new Unusable(UNREADABLE);
  }
  if (!info.isFile()) throw new Unusable(UNREADABLE);
  if ((Number(info.mode) & 0o177) !== 0) throw new Unusable(TOO_OPEN);
  if (Number(info.size) > MAX_FILE) throw new Unusable(BROKEN);
  const text = await files.readFile(path, "utf8").catch(() => {
    throw new Unusable(UNREADABLE);
  });
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Unusable(BROKEN);
  }
  if (!isStored(value)) throw new Unusable(BROKEN);
  return value;
}

async function replace(path: string, next: Stored, rename: typeof files.rename): Promise<void> {
  assert(isStored(next), "only a checked key may be written");
  const folder = dirname(path);
  await files.mkdir(folder, { recursive: true, mode: 0o700 });
  await files.chmod(folder, 0o700);
  for (const name of await files.readdir(folder)) {
    if (LEFTOVER.test(name)) await files.rm(join(folder, name), { force: true });
  }
  const temporary = join(folder, `.connections-${randomUUID()}.tmp`);
  try {
    const handle = await files.open(temporary, "wx", 0o600);
    try {
      await handle.chmod(0o600);
      await handle.writeFile(`${JSON.stringify(next, null, 2)}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, path);
  } finally {
    await files.rm(temporary, { force: true });
  }
}

const queues = new Map<string, Promise<unknown>>();

function inTurn<T>(path: string, work: () => Promise<T>): Promise<T> {
  const next = (queues.get(path) ?? Promise.resolve()).then(work, work);
  queues.set(path, next);
  return next;
}

export function ago(then: Date, now: Date): string {
  const seconds = Math.floor((now.getTime() - then.getTime()) / 1000);
  if (seconds < 60) return "just now";
  const [size, unit] =
    seconds < 3600 ? [60, "minute"] : seconds < 86_400 ? [3600, "hour"] : [86_400, "day"];
  const count = Math.floor(seconds / (size as number));
  return `${count} ${unit}${count === 1 ? "" : "s"} ago`;
}

function stateOf(kept: Kept | undefined, now: Date): KeyState {
  if (!kept) return { saved: false, test: null };
  const test = kept.test && { result: kept.test.result, ago: ago(new Date(kept.test.at), now) };
  return { saved: true, test };
}

/**
 * Reads and changes the key file. Changes run one at a time and replace the file whole.
 * Only `use` hands out a key, and only for a call to the service it belongs to.
 */
export function connectionStore(path: string, { rename = files.rename } = {}) {
  const changeStored = <T>(edit: (stored: Stored) => T): Promise<T> =>
    inTurn(path, async () => {
      const stored = await load(path);
      const answer = edit(stored);
      await replace(path, stored, rename);
      return answer;
    });
  const change = <T>(edit: (services: Stored["services"]) => T): Promise<T> =>
    changeStored((stored) => edit(stored.services));
  return {
    async read(now = new Date()) {
      try {
        const { services, hosted } = await load(path);
        const keys = Object.fromEntries(
          SERVICES.map((service) => [service, stateOf(services[service], now)]),
        ) as Record<Service, KeyState>;
        return { ok: true as const, keys, database: hosted !== undefined };
      } catch (error) {
        if (!(error instanceof Unusable)) throw error;
        return { ok: false as const, problem: error.message };
      }
    },
    save: (service: Service, key: string) =>
      change((services) => {
        const id = randomUUID();
        services[service] = { id, key, test: null };
        return id;
      }),
    /** The passwords and salt stay while the project stays, so a set up project keeps working. */
    saveDatabase: (address: string, ref: string) =>
      changeStored((stored) => {
        const made = () => randomBytes(32).toString("base64url");
        const before = stored.hosted && parseAddress(stored.hosted.address);
        const kept = before?.ok && before.address.ref === ref ? stored.hosted : undefined;
        stored.hosted = {
          webReader: kept?.webReader ?? made(),
          indexer: kept?.indexer ?? made(),
          ownerAdmin: kept?.ownerAdmin ?? made(),
          salt: kept?.salt ?? made(),
          address,
        };
      }),
    removeDatabase: () =>
      changeStored((stored) => {
        delete stored.hosted;
      }),
    remove: (service: Service) =>
      change((services) => {
        delete services[service];
      }),
    /** The saved Vercel token with the project chosen for it, or null without a token. */
    async vercel() {
      const kept = (await load(path)).services.vercel;
      return kept ? { id: kept.id, key: kept.key, site: kept.site ?? null } : null;
    },
    /** Keeps the choice beside the token it was made with; a replaced token starts over. */
    choose: (id: string, project: Project) =>
      change((services) => {
        const kept = services.vercel;
        if (kept?.id !== id) return false;
        if (kept.site?.project.id !== project.id) kept.site = { project, sent: {} };
        return true;
      }),
    remember: (id: string, projectId: string, sent: Record<string, Sent>) =>
      change((services) => {
        const site = services.vercel?.id === id ? services.vercel.site : undefined;
        if (site?.project.id === projectId) site.sent = { ...site.sent, ...sent };
      }),
    async use(service: Service) {
      const kept = (await load(path)).services[service];
      return kept ? { id: kept.id, key: kept.key } : null;
    },
    record: (service: Service, id: string, result: TestResult, at: Date) =>
      change((services) => {
        const kept = services[service];
        if (kept?.id === id) kept.test = { result, at: at.toISOString() };
      }),
  };
}

type Call = {
  url: string;
  headers: Readonly<Record<string, string>>;
  answers: (body: Record<string, unknown>) => boolean;
};

const CALLS: Readonly<Record<Service, Call>> = {
  vercel: {
    url: "https://api.vercel.com/v2/user",
    headers: {},
    answers: (body) => isObject(body.user),
  },
  github: {
    url: "https://api.github.com/user",
    headers: {
      accept: "application/vnd.github+json",
      "user-agent": "local-admin",
      "x-github-api-version": "2026-03-10",
    },
    answers: (body) => typeof body.login === "string",
  },
  anthropic: {
    url: "https://api.anthropic.com/v1/models",
    headers: { "anthropic-version": "2026-10-21" },
    answers: (body) => Array.isArray(body.data),
  },
};

async function capped(response: Response): Promise<string | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_ANSWER) {
      reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function judge(call: Call, text: string | null): TestResult {
  if (text === null) return "unexpected";
  try {
    const body: unknown = JSON.parse(text);
    return isObject(body) && call.answers(body) ? "works" : "unexpected";
  } catch {
    return "unexpected";
  }
}

/** One read-only call to a fixed address. The service's own words are never passed on. */
export async function testKey(
  service: Service,
  key: string,
  { fetch = globalThis.fetch as Fetch, timeoutMs = TIMEOUT_MS, env = process.env as Env } = {},
): Promise<TestResult> {
  const call = CALLS[service];
  const url = service === "vercel" ? `${vercelBase(env)}/v2/user` : call.url;
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: { ...call.headers, authorization: `Bearer ${key}` },
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status === 200) return judge(call, await capped(response));
    response.body?.cancel().catch(() => {});
    const limited = response.headers.get("x-ratelimit-remaining") === "0";
    const refused = response.status === 401 || (response.status === 403 && !limited);
    return refused ? "refused" : "unexpected";
  } catch {
    return "unreachable";
  }
}

const unread = (path: string, reason: string): { ok: false; problems: Problem[] } => ({
  ok: false,
  problems: [{ path, reason }],
});

const RELOAD = "The request could not be read. Reload the page and try again.";

function parseService(value: unknown): Parsed<Service> {
  return hasExactly(value, ["service"]) && isService(value.service)
    ? { ok: true, data: value.service }
    : unread("", RELOAD);
}

function parseDatabase(value: unknown): Parsed<{ address: string; ref: string }> {
  if (!hasExactly(value, ["address"]) || typeof value.address !== "string") {
    return unread("", RELOAD);
  }
  const address = value.address.trim();
  const read = parseAddress(address);
  return read.ok
    ? { ok: true, data: { address, ref: read.address.ref } }
    : unread("address", read.reason);
}

function parseNothing(value: unknown): Parsed<null> {
  return hasExactly(value, []) ? { ok: true, data: null } : unread("", RELOAD);
}

function parseVerb(value: unknown): Parsed<Verb> {
  return hasExactly(value, ["verb"]) && VERBS.includes(value.verb as Verb)
    ? { ok: true, data: value.verb as Verb }
    : unread("", RELOAD);
}

function parseKey(value: unknown): Parsed<{ service: Service; key: string }> {
  if (!hasExactly(value, ["service", "key"]) || !isService(value.service)) {
    return unread("", RELOAD);
  }
  const key = typeof value.key === "string" ? value.key.trim() : "";
  return isKey(key)
    ? { ok: true, data: { service: value.service, key } }
    : unread("key", "Paste the whole key: 16 to 512 characters, with no spaces or line breaks.");
}

/** Keys do not live in the database, so their routes must not need it to be running. */
export const noDatabase: Database = (use) =>
  use({
    sql: { begin: (work: (tx: null) => unknown) => work(null) },
  } as unknown as Connection);

export function connectionRoutes({
  path = connectionsFile(),
  fetch,
  timeoutMs,
  rename,
  now = () => new Date(),
  claimMs,
}: {
  path?: string;
  claimMs?: number;
  fetch?: Fetch;
  timeoutMs?: number;
  rename?: typeof files.rename;
  now?: () => Date;
} = {}) {
  const store = connectionStore(path, { rename });

  const answer = async (
    service: Service,
    work: () => Promise<unknown>,
  ): Promise<SaveOutcome<KeyState>> => {
    const refuse = (reason: string) => ({
      status: "invalid" as const,
      problems: [{ path: "", reason }],
    });
    try {
      if ((await work()) === false) return refuse("No key is saved for this service.");
      const read = await store.read(now());
      if (!read.ok) return refuse(read.problem);
      return { status: "saved", version: "kept", value: read.keys[service] };
    } catch (error) {
      if (error instanceof Unusable) return refuse(error.message);
      throw error;
    }
  };

  const check = async (service: Service): Promise<boolean> => {
    const kept = await store.use(service);
    if (!kept) return false;
    const result = await testKey(service, kept.key, { fetch, timeoutMs });
    await store.record(service, kept.id, result, now());
    return true;
  };

  const hostedDir = join(dirname(path), "supabase");
  const refused = (reason: string) => ({
    status: "invalid" as const,
    problems: [{ path: "", reason }],
  });
  const kept = <V>(value: V) => ({ status: "saved" as const, version: "kept", value });
  const answerDatabase = async (work: () => Promise<unknown>) => {
    const why = held(hostedDir);
    if (why) return refused(why);
    try {
      await work();
      return kept(null);
    } catch (error) {
      if (!(error instanceof Unusable)) throw error;
      return refused(error.message);
    }
  };
  const runJob = async (verb: Verb): Promise<SaveOutcome<HostedView>> => {
    const view = hostedView(hostedDir, now());
    const read = await store.read(now());
    if (verb !== "back") {
      if (!read.ok) return refused(read.problem);
      if (!read.database) return refused("Save the database address first.");
      if (view.problem) return refused(view.problem);
    }
    if (view.job?.state === "running") return refused("A step is still running.");
    if (!(await askJob(hostedDir, verb, { claimMs }))) {
      return refused("The backup helper is not running. Start the admin again, then try again.");
    }
    return kept({ ...view, job: { verb, state: "running", words: "", steps: [] } });
  };
  const route = <T, V = KeyState>(
    parse: (value: unknown) => Parsed<T>,
    run: (data: T) => Promise<SaveOutcome<V>>,
  ) =>
    action<T, V>(
      { parse, save: (_tx, data) => run(data), maxBytes: 4096 },
      { database: noDatabase, log: (message) => console.error(message) },
    );

  return {
    "key-save": route(parseKey, ({ service, key }) =>
      answer(service, async () => {
        await store.save(service, key);
        await check(service);
      }),
    ),
    "key-test": route(parseService, (service) => answer(service, () => check(service))),
    "key-remove": route(parseService, (service) => answer(service, () => store.remove(service))),
    "supabase-save": route(parseDatabase, ({ address, ref }) =>
      answerDatabase(() => store.saveDatabase(address, ref)),
    ),
    "supabase-remove": route(parseNothing, () => answerDatabase(() => store.removeDatabase())),
    "supabase-run": route(parseVerb, runJob),
    "supabase-status": route(parseNothing, async () => kept(hostedView(hostedDir, now()))),
  };
}

type GithubFacts = { login: string; synced: Date | string | null } | null;

const githubFacts = (database: Database) => (): Promise<GithubFacts> =>
  database(async (connection) => {
    const [batch] = await connection.sql<{ synced: string | null }[]>`
      select finished_at as synced from sync_batches
      where status = 'complete' order by id desc limit 1`;
    return { login: await syncLogin(connection), synced: batch?.synced ?? null };
  });

const UNKNOWN_STATE =
  "secrets/supabase/state.json cannot be read, so nothing is written anywhere. Move it aside, then set up again.";

/** What the dashboard shows of the helper's state. It holds no secret. */
export function hostedView(dir: string, now: Date): HostedView {
  const none = { use: "local", setUp: false, copy: null, job: null, problem: null } as const;
  try {
    const state = readState(dir);
    if (!state) return none;
    const { use, setUp, copy, job } = state;
    return {
      use,
      setUp,
      copy: copy && {
        equal: copy.equal,
        tables: copy.tables,
        rows: copy.rows,
        ago: ago(new Date(copy.at), now),
      },
      job,
      problem: null,
    };
  } catch {
    return { ...none, problem: UNKNOWN_STATE };
  }
}

/** Why the address may not change now, or null. */
function held(dir: string): string | null {
  const view = hostedView(dir, new Date());
  if (view.problem) return view.problem;
  if (view.use === "hosted") return "Go back to this computer before changing the address.";
  return view.job?.state === "running" ? "A step is still running. Wait for it to end." : null;
}

/** Everything the Connections tab is told. No key is part of it. */
export async function readConnections({
  path = connectionsFile(),
  now = () => new Date(),
  github = githubFacts(withDatabase),
  backedUp = lastBackupAt,
}: {
  path?: string;
  now?: () => Date;
  github?: () => Promise<GithubFacts>;
  backedUp?: () => string | null;
} = {}): Promise<Omit<ConnectionsView, "vercel">> {
  const at = now();
  const made = backedUp();
  const [read, asked] = await Promise.all([
    connectionStore(path).read(at),
    github().then(
      (facts) => ({ database: "up" as const, facts }),
      () => ({ database: "down" as const, facts: null }),
    ),
  ]);
  return {
    database: asked.database,
    problem: read.ok ? null : read.problem,
    keys: read.ok ? read.keys : null,
    supabase: {
      saved: read.ok && read.database,
      lastBackup: made === null ? null : ago(new Date(made), at),
      hosted: hostedView(join(dirname(path), "supabase"), at),
    },
    github: {
      login: asked.facts?.login || null,
      lastSync: asked.facts?.synced ? ago(new Date(asked.facts.synced), at) : null,
    },
  };
}
