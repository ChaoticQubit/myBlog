import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const KEY_ENV = "ADMIN_KEY";
export const KEY_COOKIE = "admin_key";
export const KEY_PARAM = "key";

export type Access = "cookie" | "exchange" | "deny";

/** A fresh 32-byte key as 64 hex characters. */
export function generateKey(): string {
  return randomBytes(32).toString("hex");
}

/** Constant-time comparison; both sides are hashed first so the length does not leak. */
export function keyMatches(candidate: string | null | undefined, key: string): boolean {
  if (key === "" || typeof candidate !== "string") return false;
  const a = createHash("sha256").update(candidate).digest();
  const b = createHash("sha256").update(key).digest();
  return timingSafeEqual(a, b);
}

/** The value of one cookie from a Cookie header, or null. */
export function cookieValue(header: string | null, name: string): string | null {
  if (header === null) return null;
  for (const part of header.split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

/**
 * Decides how a request proves it holds the key.
 * A valid cookie passes. A GET carrying the right key in the query is exchanged for the cookie.
 * Everything else, including every request when no key is configured, is denied.
 */
export function judgeAccess(
  method: string,
  cookieHeader: string | null,
  queryKey: string | null,
  key: string,
): Access {
  if (key === "") return "deny";
  if (keyMatches(cookieValue(cookieHeader, KEY_COOKIE), key)) return "cookie";
  if (method === "GET" && keyMatches(queryKey, key)) return "exchange";
  return "deny";
}

export const KEY_COOKIE_ATTRIBUTES = "HttpOnly; SameSite=Strict; Path=/";
