import assert from "node:assert/strict";
import { assertRole, connect, type Env } from "@myblog/db/client";

export type ContactLink = {
  readonly kind: string;
  readonly label: string;
  readonly url: string;
};

const ALLOWED_URL = /^(https:\/\/|mailto:)[^\s]+$/;
const MAX_URL = 500;

/**
 * Checks one row of `public_contact_links` and returns it as a link.
 * The database already enforces this shape, so a failure means the row or
 * the view changed and the build must stop.
 */
export function toContactLink(row: unknown): ContactLink {
  assert(typeof row === "object" && row !== null, "contact link row must be an object");
  const { kind, label, url } = row as Record<string, unknown>;
  assert(typeof kind === "string" && kind !== "", "contact link kind must be a non-empty string");
  assert(typeof label === "string" && label.trim() !== "", "contact link label must be non-empty");
  assert(
    typeof url === "string" && url.length <= MAX_URL && ALLOWED_URL.test(url),
    "contact link url must be an https or mailto URL",
  );
  return { kind, label, url };
}

/**
 * Reads the public contact links at build time as `web_reader`.
 * An unset `DATABASE_URL_WEB_READER` gives an empty list, except in a
 * production build, where it throws. A URL that is set but cannot be read
 * always throws, so a broken database never ships an empty page.
 */
export async function readContactLinks(env: Env = process.env): Promise<readonly ContactLink[]> {
  const url = env.DATABASE_URL_WEB_READER ?? "";
  if (url === "") {
    if (env.VERCEL_ENV === "production") {
      throw new Error("DATABASE_URL_WEB_READER must be set in a production build");
    }
    return [];
  }
  const connection = connect("web_reader", env);
  try {
    await assertRole(connection);
    const rows = await connection.sql`
      select kind, label, url from public.public_contact_links order by position, id
    `;
    return rows.map(toContactLink);
  } finally {
    await connection.close();
  }
}
