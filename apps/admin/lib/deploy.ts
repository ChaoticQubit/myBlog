import assert from "node:assert/strict";
import { connectResolved, type Env, type Resolved } from "./target.ts";

export const HOOK_PREFIX = "https://api.vercel.com/";
export const DEFAULT_DEBOUNCE_MS = 3000;
const MAX_DEBOUNCE_MS = 60_000;
const REQUEST_TIMEOUT_MS = 10_000;
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost"]);

export type DeployOutcome = { ok: boolean; status?: number; reason?: string };
export type NotifyResult = "scheduled" | "coalesced" | "local" | "failed";
export type Recorder = (resolved: Resolved, outcome: DeployOutcome) => Promise<void>;
export type DeployOptions = {
  env?: Env;
  fetch?: typeof fetch;
  debounceMs?: number;
  record?: Recorder;
};

/**
 * Returns the hook address when it starts with the Vercel API prefix and carries no
 * credentials. Plain loopback http is accepted only while ADMIN_DEPLOY_ALLOW_LOOPBACK=1,
 * which only the local test stack sets. The error text never repeats the address.
 */
export function validateHookUrl(raw: string, env: Env): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("the deploy hook is not a valid URL");
  }
  const loopback =
    env.ADMIN_DEPLOY_ALLOW_LOOPBACK === "1" &&
    parsed.protocol === "http:" &&
    LOOPBACK_HOSTS.has(parsed.hostname);
  const vercel = parsed.href.startsWith(HOOK_PREFIX) && parsed.origin === "https://api.vercel.com";
  if (!(loopback || vercel) || parsed.username !== "" || parsed.password !== "") {
    throw new Error("the deploy hook must start with https://api.vercel.com/");
  }
  return parsed.href;
}

/** True only when the owner has set a hook address; the address itself is never exposed. */
export function hookConfigured(env: Env = process.env): boolean {
  return (env.VERCEL_DEPLOY_HOOK_URL ?? "") !== "";
}

/**
 * Reads ADMIN_DEPLOY_DEBOUNCE_MS: unset or empty gives the default, anything else must be a
 * plain whole number of milliseconds from 0 to 60000, or this throws naming the variable.
 */
export function parseDebounceMs(env: Env): number {
  const raw = env.ADMIN_DEPLOY_DEBOUNCE_MS;
  if (raw === undefined || raw === "") return DEFAULT_DEBOUNCE_MS;
  const value = /^\d{1,5}$/.test(raw) ? Number(raw) : Number.NaN;
  if (!(Number.isInteger(value) && value <= MAX_DEBOUNCE_MS)) {
    throw new Error(
      "ADMIN_DEPLOY_DEBOUNCE_MS must be a whole number of milliseconds from 0 to 60000",
    );
  }
  return value;
}

const CONFIGURED_DEBOUNCE_MS = parseDebounceMs(process.env);

/** Writes the result as an owner_admin audit event in the database the save went to. */
export const recordAudit: Recorder = async (resolved, outcome) => {
  const connection = connectResolved(resolved);
  await connection.sql`insert into audit_events (actor, action, subject_type, detail)
    values ('owner_admin', 'deploy.hook', 'deploy', ${JSON.stringify(outcome)}::jsonb)`;
};

async function send(env: Env, doFetch: typeof fetch): Promise<DeployOutcome> {
  let url: string;
  try {
    url = validateHookUrl(env.VERCEL_DEPLOY_HOOK_URL ?? "", env);
  } catch {
    const unset = !hookConfigured(env);
    return {
      ok: false,
      reason: unset ? "the deploy hook is not set" : "the deploy hook is not allowed",
    };
  }
  try {
    const response = await doFetch(url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    await response.arrayBuffer().catch(() => undefined);
    return response.ok
      ? { ok: true, status: response.status }
      : { ok: false, status: response.status, reason: `the hook answered ${response.status}` };
  } catch (error) {
    const name = error instanceof Error ? error.name : "Error";
    return { ok: false, reason: `the request failed (${name})` };
  }
}

/**
 * One deployer holds one pending timer. The first prod save of a burst starts it, later saves
 * inside the window join it, and when it fires one POST goes out and its result is recorded.
 * A save on any other target is ignored; nothing here reads or logs the hook address.
 */
export function createDeployer(options: DeployOptions = {}) {
  const env = options.env ?? process.env;
  const doFetch = options.fetch ?? fetch;
  const record = options.record ?? recordAudit;
  const windowMs = options.debounceMs ?? parseDebounceMs(env);
  let pending: { resolved: Resolved } | null = null;

  async function fire(): Promise<void> {
    const current = pending;
    pending = null;
    assert(current !== null, "the deploy timer fired with nothing pending");
    const outcome = await send(env, doFetch);
    try {
      await record(current.resolved, outcome);
    } catch {
      console.error("deploy: the result could not be recorded");
    }
  }

  function notify(resolved: Resolved): NotifyResult {
    assert(
      resolved.target === "local" || resolved.target === "prod",
      "the deploy trigger needs a resolved target",
    );
    if (resolved.target !== "prod") return "local";
    if (pending !== null) {
      pending.resolved = resolved;
      return "coalesced";
    }
    pending = { resolved };
    const timer = setTimeout(() => void fire(), windowMs);
    timer.unref?.();
    return "scheduled";
  }

  return { notify };
}

type Deployer = { notify: (resolved: Resolved) => NotifyResult };
type Slot = { __adminDeployer?: Deployer };
type AfterSaveOptions = { deployer?: Deployer; record?: Recorder };

/**
 * Called by a route right after a save that changed public data. Only a prod target deploys.
 * The deployer lives on globalThis so every route bundle shares one debounce window. It never
 * throws: a failure to schedule is recorded as a failed deploy and the save keeps its answer.
 */
export function afterPublicSave(resolved: Resolved, options: AfterSaveOptions = {}): NotifyResult {
  try {
    const slot = globalThis as Slot;
    slot.__adminDeployer ??= createDeployer({ debounceMs: CONFIGURED_DEBOUNCE_MS });
    return (options.deployer ?? slot.__adminDeployer).notify(resolved);
  } catch {
    const record = options.record ?? recordAudit;
    const outcome = { ok: false, reason: "the deploy could not be scheduled" };
    void Promise.resolve()
      .then(() => record(resolved, outcome))
      .catch(() => {
        console.error("deploy: the failure could not be recorded");
      });
    return "failed";
  }
}
