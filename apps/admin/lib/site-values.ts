import { open } from "node:fs/promises";
import { isIP } from "node:net";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { parseAddress, readHostedSecrets, roleUrl } from "@myblog/db/hosted";
import { readState } from "@myblog/db/hosted-state";
import { SUPABASE_ROOT_CA } from "@myblog/db/supabase-ca";
import {
  certificatesOnly,
  decideSslMode,
  misencodedPassword,
  TlsPolicyError,
} from "@myblog/db/tls";
import { CERTIFICATE_PATH, SENT, type SiteVariable } from "./site-env.ts";

export type Saved = { vercel?: string; github?: string; anthropic?: string };
export type Sources = {
  readonly dotenv: Readonly<Record<string, string | undefined>>;
  readonly saved: Saved;
  readonly certificate: string | null;
};
export type SiteValue = { readonly name: string; readonly secret: boolean } & (
  | { readonly state: "ready"; readonly value: string }
  | { readonly state: "absent" | "refused"; readonly reason: string }
);

const MAX_FILE = 64 * 1024;
const PRIVATE_SUFFIXES = ["localhost", "local", "internal", "lan", "home", "arpa", "localdomain"];
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const TOP_LABEL = /^([a-z]{2,63}|xn--[a-z0-9-]{2,59})$/;
const MINIMUM_PART = 6;
const READER = /^web_reader(\.[a-z0-9]+)?$/;

function publicAddress(host: string): boolean {
  const [a = 0, b = 0] = host.split(".").map(Number);
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b < 128) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b < 32) return false;
  if (a === 192 && b === 168) return false;
  return !(a === 198 && (b === 18 || b === 19));
}

/** True only for an address a hosted function could reach across the public internet. */
export function isPublicHost(raw: string): boolean {
  const host = raw
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (isIP(host) === 4) return publicAddress(host);
  if (isIP(host) === 6) return /^[23]/.test(host) && !host.startsWith("2002:");
  const labels = host.split(".");
  const top = labels.at(-1) ?? "";
  if (labels.length < 2 || !labels.every((label) => LABEL.test(label))) return false;
  return TOP_LABEL.test(top) && !PRIVATE_SUFFIXES.includes(top);
}

const decoded = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

function databaseFault(raw: string, hasCertificate: boolean): string | null {
  const unreadable = "It is not a database address that can be read.";
  const url = URL.parse(raw);
  if (!url || misencodedPassword(raw, url)) return unreadable;
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") return unreadable;
  if (!READER.test(url.username)) {
    return "It does not connect as web_reader, the only role the site may use.";
  }
  if ([...url.searchParams.keys()].some((key) => key !== "sslmode")) {
    return "It carries a parameter other than sslmode.";
  }
  if (!isPublicHost(url.hostname)) return "It points at this computer or a private network.";
  try {
    const mode = decideSslMode(url.hostname, url.searchParams.get("sslmode"), hasCertificate);
    return mode === "verify-full" ? null : "It does not check the database's certificate.";
  } catch (error) {
    if (!(error instanceof TlsPolicyError)) throw error;
    return "It does not check the database's certificate.";
  }
}

function embedFault(raw: string): string | null {
  const url = URL.parse(raw);
  if (url?.protocol !== "https:" || url.username !== "" || url.password !== "") {
    return "It must be an https address with no user name in it.";
  }
  return isPublicHost(url.hostname) ? null : "It points at this computer or a private network.";
}

/** Every credential on this computer that the hosted site must never hold. */
function forbidden({ dotenv, saved }: Sources): string[] {
  const passwords = ["PROD_DATABASE_URL", "PROD_INDEXER_URL", "PROD_OWNER_ADMIN_URL"].map((name) =>
    decoded(URL.parse(dotenv[name] ?? "")?.password ?? ""),
  );
  const named = [
    "DB_PASSWORD",
    "OWNER_ADMIN_PASSWORD",
    "INDEXER_PASSWORD",
    "PROD_OWNER_ADMIN_PASSWORD",
    "PROD_INDEXER_PASSWORD",
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "VERCEL_TOKEN",
  ].map((name) => dotenv[name]);
  return [saved.vercel, saved.github, ...named, ...passwords].filter(
    (secret): secret is string => secret !== undefined && secret !== "",
  );
}

function carries(value: string, secrets: readonly string[]): boolean {
  const password = decoded(URL.parse(value)?.password ?? "");
  return secrets.some((secret) =>
    secret.length < MINIMUM_PART
      ? value === secret || password === secret
      : value.includes(secret) || decoded(value).includes(secret),
  );
}

type Found = { value: string } | { missing: string };

function certificateOk(sources: Sources): boolean {
  return sources.certificate !== null && certificatesOnly(sources.certificate);
}

function find({ from }: SiteVariable, sources: Sources): Found {
  switch (from.kind) {
    case "fixed":
      return { value: from.value };
    case "dotenv": {
      const value = sources.dotenv[from.name] ?? "";
      return value === "" ? { missing: `Add ${from.name} to the .env file.` } : { value };
    }
    case "saved": {
      const value = sources.saved[from.service] ?? "";
      return value === "" ? { missing: "Save an Anthropic key first." } : { value };
    }
    case "certificate":
      return sources.certificate === null
        ? { missing: "No DB_CA_FILE is set, so none is needed." }
        : { value: sources.certificate };
    case "certificate-path":
      return certificateOk(sources)
        ? { value: CERTIFICATE_PATH }
        : { missing: "Goes with the certificate." };
  }
}

function fault(name: string, value: string, sources: Sources): string | null {
  if (name === "DB_CA_PEM") {
    return certificatesOnly(value) ? null : "DB_CA_FILE holds more than certificates.";
  }
  if (name === "DATABASE_URL_WEB_READER") return databaseFault(value, certificateOk(sources));
  if (name === "EMBED_URL") return embedFault(value);
  return null;
}

/** Each variable with its value, or the reason it will not be sent. No reason holds a value. */
export function siteValues(sources: Sources): SiteValue[] {
  const secrets = forbidden(sources);
  return SENT.map((variable): SiteValue => {
    const { name, secret } = variable;
    const found = find(variable, sources);
    if ("missing" in found) return { name, secret, state: "absent", reason: found.missing };
    const reason = carries(found.value, secrets)
      ? "It holds a password or key that must stay on this computer."
      : fault(name, found.value, sources);
    return reason === null
      ? { name, secret, state: "ready", value: found.value }
      : { name, secret, state: "refused", reason };
  });
}

async function readSmall(path: string): Promise<string | null> {
  const handle = await open(path, "r").catch(() => null);
  if (!handle) return null;
  try {
    const info = await handle.stat();
    return info.isFile() && info.size <= MAX_FILE ? await handle.readFile("utf8") : null;
  } finally {
    await handle.close();
  }
}

/**
 * The values a set up hosted project gives, under the names the .env file would use. The other
 * addresses are there so their passwords are known and refused in anything sent.
 */
function hostedValues(root: string): Record<string, string> | null {
  const state = readState(join(root, "secrets", "supabase"));
  const secrets = readHostedSecrets(join(root, "secrets", "connections.json"));
  const read = secrets && parseAddress(secrets.address);
  if (!state?.setUp || !secrets || !read?.ok || read.address.ref !== state.ref) return null;
  const { address } = read;
  return {
    PROD_DATABASE_URL: roleUrl(address, "postgres", address.password),
    PROD_OWNER_ADMIN_URL: roleUrl(address, "owner_admin", secrets.ownerAdmin),
    PROD_INDEXER_URL: roleUrl(address, "indexer", secrets.indexer),
    PROD_WEB_READER_URL: roleUrl(address, "web_reader", secrets.webReader, 6543),
    CHAT_VISITOR_SALT: secrets.salt,
  };
}

/**
 * The production values on this computer: a set up hosted project first, then the .env file at
 * the repository root, and the certificate PGSSLROOTCERT or DB_CA_FILE names. The admin's own
 * database addresses are local ones and are never read here.
 */
export async function readSources(
  root: string,
  saved: Saved,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<Sources> {
  const text = await readSmall(join(root, ".env"));
  const dotenv = text === null ? {} : (parseEnv(text) as Record<string, string>);
  const hosted = hostedValues(root);
  if (hosted) {
    return { dotenv: { ...dotenv, ...hosted }, saved, certificate: SUPABASE_ROOT_CA };
  }
  const named = env.PGSSLROOTCERT || dotenv.DB_CA_FILE || "";
  const certificate =
    named === "" || named === "system" ? null : await readSmall(resolve(root, named));
  return { dotenv, saved, certificate };
}
