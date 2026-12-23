import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";

const LOCAL_HOSTS = new Set(["db", "localhost", "127.0.0.1", "::1", "[::1]"]);
const REFUSED_MODES = new Set(["disable", "allow", "prefer"]);
const KNOWN_MODES = new Set([...REFUSED_MODES, "require", "verify-ca", "verify-full"]);
const FORBIDDEN_PARAMETERS = [
  "sslrootcert",
  "sslcert",
  "sslkey",
  "port",
  "host",
  "user",
  "password",
];

export class TlsPolicyError extends Error {}

export type Trust =
  { kind: "system"; id: "system" } | { kind: "file"; id: string; path: string; bytes: Buffer };

export function isLocalHost(host: string): boolean {
  return LOCAL_HOSTS.has(host.toLowerCase());
}

/**
 * The one rule for PGSSLROOTCERT, shared by the client and scripts/db.ts. Unset, empty or the word
 * system means the system roots. Anything else must be a regular file (a symlink is followed, a
 * directory, FIFO or device is refused) and is read once. id is "system" or the sha256 of the file.
 */
export function resolveTrust(rootCert: string | undefined): Trust {
  if (rootCert === undefined || rootCert === "" || rootCert === "system") {
    return { kind: "system", id: "system" };
  }
  try {
    if (!statSync(rootCert).isFile()) throw new Error("not a regular file");
    const bytes = readFileSync(rootCert);
    return {
      kind: "file",
      id: createHash("sha256").update(bytes).digest("hex"),
      path: rootCert,
      bytes,
    };
  } catch {
    throw new TlsPolicyError(
      "PGSSLROOTCERT must be unset, system, or the path of a readable regular file",
    );
  }
}

/**
 * Returns the name of the first url query parameter that would override the environment or the url
 * authority (a trust file, a client certificate, the port, the host or the credentials), else null.
 * Only the fixed name is returned, never a value.
 */
export function forbiddenParameter(params: URLSearchParams): string | null {
  for (const key of params.keys()) {
    const name = key.toLowerCase();
    if (FORBIDDEN_PARAMETERS.includes(name)) return name;
  }
  return null;
}

/**
 * True when a postgres url looks like it holds an unencoded password: an @ after the authority, a
 * fragment, or an @ with an empty user. Such a url parses with a piece of the password as its host
 * or database name.
 */
export function misencodedPassword(url: string, parsed: URL): boolean {
  if (parsed.hash !== "") return true;
  if (/@/.test(parsed.pathname) || /@/.test(parsed.search)) return true;
  return url.includes("@") && parsed.username === "";
}

/**
 * Decides the sslmode for one connection. A local host keeps whatever the url asked for.
 * Any other host must have its certificate checked: no sslmode means verify-full, verify-ca
 * is raised to verify-full, and require is refused unless a private CA file is supplied, because
 * require skips the check. disable, allow, prefer or anything unknown is refused.
 */
export function decideSslMode(
  host: string,
  requested: string | null,
  hasRootCert = false,
): string | null {
  const mode = requested === null || requested === "" ? null : requested.toLowerCase();
  if (isLocalHost(host)) return mode;
  if (mode === null || mode === "verify-full" || mode === "verify-ca") return "verify-full";
  if (mode === "require") {
    if (hasRootCert) return "verify-full";
    throw new TlsPolicyError(
      "sslmode=require does not check the certificate; use verify-full or set PGSSLROOTCERT to a private CA file",
    );
  }
  if (!KNOWN_MODES.has(mode)) {
    throw new TlsPolicyError("an unknown sslmode was given; a non-local database host needs TLS");
  }
  throw new TlsPolicyError(
    `sslmode=${mode} does not require TLS; a non-local database host needs TLS`,
  );
}

const CERTIFICATE_BLOCK = /-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]*?-----END CERTIFICATE-----/g;

/** True for PEM text that is one or more certificates and nothing else, so never a key. */
export function certificatesOnly(text: string): boolean {
  const rest = text.replace(CERTIFICATE_BLOCK, "");
  return rest !== text && rest.trim() === "";
}
