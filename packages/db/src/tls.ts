const LOCAL_HOSTS = new Set(["db", "localhost", "127.0.0.1", "::1", "[::1]"]);
const VERIFIED_MODES = new Set(["require", "verify-ca", "verify-full"]);
const REFUSED_MODES = new Set(["disable", "allow", "prefer"]);

export class TlsPolicyError extends Error {}

export function isLocalHost(host: string): boolean {
  return LOCAL_HOSTS.has(host.toLowerCase());
}

/**
 * Decides the sslmode for one connection. A local host keeps whatever the url asked for.
 * Any other host must use TLS: no sslmode means verify-full, require, verify-ca and
 * verify-full are kept, and disable, allow, prefer or anything unknown is refused.
 */
export function decideSslMode(host: string, requested: string | null): string | null {
  const mode = requested === null || requested === "" ? null : requested.toLowerCase();
  if (isLocalHost(host)) return mode;
  if (mode === null) return "verify-full";
  if (VERIFIED_MODES.has(mode)) return mode;
  const why = REFUSED_MODES.has(mode) ? "does not require TLS" : "is not a known mode";
  throw new TlsPolicyError(`sslmode=${mode} ${why}; a non-local database host needs TLS`);
}
