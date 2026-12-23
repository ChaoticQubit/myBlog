import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Role } from "./client.ts";
import { isLocalHost, misencodedPassword } from "./tls.ts";

/** Which hosts an address may name, and the root their certificates must chain to. */
export type Trust = { readonly hostSuffix: string; readonly rootCert: string };

export const SUPABASE_HOSTS = ".pooler.supabase.com";

export type Address = { readonly host: string; readonly ref: string; readonly password: string };

export type ReadAddress =
  | { readonly ok: true; readonly address: Address }
  | { readonly ok: false; readonly reason: string };

const COPY_IT = "In Supabase, open Connect and copy the Session pooler address.";
const PRIVATE_HOST = /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[)/;
const REF_USER = /^postgres\.([a-z0-9]{6,40})$/;

const no = (reason: string): ReadAddress => ({ ok: false, reason });

const decoded = (text: string): string | null => {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
};

/**
 * Reads the Session pooler address an owner pastes. A refusal is a plain sentence that repeats no
 * part of what was pasted, because the address holds the database password.
 */
export function parseAddress(raw: string, hostSuffix: string = SUPABASE_HOSTS): ReadAddress {
  const text = raw.trim();
  if (text.includes("[YOUR-PASSWORD]")) {
    return no("Replace [YOUR-PASSWORD] with your database password first.");
  }
  if (!/^postgres(ql)?:\/\//i.test(text)) {
    return no(`That is not an address starting with postgresql://. ${COPY_IT}`);
  }
  const url = URL.parse(text);
  if (!url || misencodedPassword(text, url)) {
    return no("The password holds characters that must be percent-encoded, such as # as %23.");
  }
  const host = url.hostname.toLowerCase();
  if (/^db\.[a-z0-9]+\.supabase\.co$/.test(host)) {
    return no(`That is the direct address, which only answers over IPv6. ${COPY_IT}`);
  }
  if (host !== hostSuffix && !(hostSuffix.startsWith(".") && host.endsWith(hostSuffix))) {
    return isLocalHost(host) || PRIVATE_HOST.test(host)
      ? no("That address points at this computer or a private network.")
      : no(`That is not a Supabase pooler address. ${COPY_IT}`);
  }
  if (url.port === "6543") {
    return no(`Port 6543 is the transaction pooler. ${COPY_IT} It ends in 5432.`);
  }
  if (url.port !== "5432") return no(`The port must be 5432. ${COPY_IT}`);
  const ref = REF_USER.exec(url.username)?.[1];
  if (ref === undefined) return no(`The user must be postgres.<project ref>. ${COPY_IT}`);
  const password = decoded(url.password);
  if (password === null || password === "") return no("The address holds no database password.");
  if (url.pathname !== "/postgres") return no("The address must end in /postgres.");
  if (url.search !== "") return no("Remove everything after the database name.");
  return { ok: true, address: { host, ref, password } };
}

/** The pooler address of one role of this project. 5432 is session mode, 6543 transaction mode. */
export function roleUrl(
  { host, ref }: Address,
  role: Role | "postgres",
  password: string,
  port: 5432 | 6543 = 5432,
): string {
  assert(password !== "", "a role address needs a password");
  return `postgres://${role}.${ref}:${encodeURIComponent(password)}@${host}:${port}/postgres`;
}

/** What secrets/connections.json keeps for the hosted database. Only the admin writes it. */
export type HostedSecrets = {
  readonly address: string;
  readonly webReader: string;
  readonly indexer: string;
  readonly ownerAdmin: string;
  readonly salt: string;
};

const SECRET_FIELDS = ["address", "webReader", "indexer", "ownerAdmin", "salt"] as const;

export function isHostedSecrets(value: unknown): value is HostedSecrets {
  if (typeof value !== "object" || value === null) return false;
  const held = value as Record<string, unknown>;
  return (
    Object.keys(held).length === SECRET_FIELDS.length &&
    SECRET_FIELDS.every((field) => typeof held[field] === "string" && held[field] !== "")
  );
}

/** The saved hosted entry, or null when there is none. Trips on a file that cannot be read. */
export function readHostedSecrets(connectionsPath: string): HostedSecrets | null {
  let text: string;
  try {
    text = readFileSync(connectionsPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error("the key file cannot be read");
  }
  let held: unknown;
  try {
    held = (JSON.parse(text) as { hosted?: unknown }).hosted;
  } catch {
    throw new Error("the key file is damaged");
  }
  if (held === undefined) return null;
  assert(isHostedSecrets(held), "the key file holds a damaged database entry");
  return held;
}
