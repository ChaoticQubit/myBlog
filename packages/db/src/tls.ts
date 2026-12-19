const LOCAL_HOSTS = new Set(["db", "localhost", "127.0.0.1", "::1", "[::1]"]);
const REFUSED_MODES = new Set(["disable", "allow", "prefer"]);

export class TlsPolicyError extends Error {}

export function isLocalHost(host: string): boolean {
  return LOCAL_HOSTS.has(host.toLowerCase());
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
  const why = REFUSED_MODES.has(mode) ? "does not require TLS" : "is not a known mode";
  throw new TlsPolicyError(`sslmode=${mode} ${why}; a non-local database host needs TLS`);
}
