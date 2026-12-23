import type { Connection } from "@myblog/db/client";
import { activeIds, planActivation } from "./resume-active.ts";
import { type ActiveInfo, checkPdf } from "./resume-check.ts";

type Sql = Connection["sql"];

export type Version = {
  readonly id: number;
  readonly filename: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly uploadedAt: string;
  readonly activatedAt: string | null;
  readonly active: boolean;
  readonly pages: number | null;
  readonly sanitized: boolean;
};

export type UploadResult =
  | { readonly ok: true; readonly id: number; readonly pages: number }
  | { readonly ok: false; readonly reason: string };

export type ActivateResult = "activated" | "missing" | "unreadable";
export type DeleteResult = "deleted" | "missing" | "active";

const SAFE_NAME = /[^A-Za-z0-9._-]+/g;

/** A stored file name that cannot carry a path or markup. */
export function cleanFilename(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "";
  const cleaned = base
    .replace(SAFE_NAME, "-")
    .replace(/^[.-]+/, "")
    .slice(0, 120);
  return cleaned === "" ? "resume.pdf" : cleaned;
}

/**
 * Stores one sanitized PDF as an inactive, unapproved version, with the page count and the
 * sanitized flag the upload check produced. Only the sanitized bytes are stored, and a failed
 * check stores nothing.
 */
export async function uploadVersion(
  sql: Sql,
  filename: string,
  bytes: Uint8Array,
  check: typeof checkPdf = checkPdf,
): Promise<UploadResult> {
  const checked = await check(bytes);
  if (!checked.ok) return checked;
  const rows = await sql<{ id: string }[]>`
    insert into resume_pdfs (filename, content, pages, sanitized)
    values (${cleanFilename(filename)}, ${Buffer.from(checked.pdf)}, ${checked.pages}, true)
    returning id`;
  return { ok: true, id: Number(rows[0]?.id), pages: checked.pages };
}

/** Every version, newest first, with the stored page count; no PDF is parsed or even read. */
export async function listVersions(sql: Sql): Promise<Version[]> {
  const rows = await sql<
    {
      id: string;
      filename: string;
      size_bytes: number;
      sha256: string;
      uploaded_at: string;
      activated_at: string | null;
      active: boolean;
      pages: number | null;
      sanitized: boolean;
    }[]
  >`select id, filename, size_bytes, sha256,
      to_char(uploaded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as uploaded_at,
      activated_at, active, pages, sanitized
    from resume_pdfs order by resume_pdfs.uploaded_at desc, id desc`;
  return rows.map((row) => ({
    id: Number(row.id),
    filename: row.filename,
    sizeBytes: row.size_bytes,
    sha256: row.sha256,
    uploadedAt: row.uploaded_at,
    activatedAt: row.activated_at,
    active: row.active,
    pages: row.pages,
    sanitized: row.sanitized,
  }));
}

/** The bytes of one version for the owner's preview, or undefined when there is none. */
export async function versionBytes(sql: Sql, id: number): Promise<Uint8Array | undefined> {
  const rows = await sql<
    { content: Uint8Array }[]
  >`select content from resume_pdfs where id = ${id}`;
  return rows[0]?.content;
}

/**
 * Makes one version the only active one, which is also how a rollback works.
 * Every row is locked first and the plan from planActivation decides what is written: rows
 * leaving the active state are cleared before the row entering it is set, because the unique
 * index is not deferrable. A version without a stored passing check is never activated.
 */
export async function activateVersion(sql: Sql, id: number): Promise<ActivateResult> {
  return sql.begin(async (tx) => {
    const rows = await tx<
      { id: string; active: boolean; pages: number | null; sanitized: boolean }[]
    >`select id, active, pages, sanitized from resume_pdfs order by id for update`;
    const before = rows.map((row) => ({ id: Number(row.id), active: row.active }));
    const target = rows.find((row) => Number(row.id) === id);
    if (target === undefined) return "missing" as const;
    if (!target.sanitized || target.pages === null) return "unreadable" as const;
    const after = new Set(activeIds(planActivation(before, id)));
    const wasActive = new Set(activeIds(before));
    for (const leaving of wasActive) {
      if (!after.has(leaving))
        await tx`update resume_pdfs set active = false where id = ${leaving}`;
    }
    for (const entering of after) {
      if (wasActive.has(entering)) continue;
      await tx`update resume_pdfs set active = true, approved_at = coalesce(approved_at, now()),
        activated_at = now() where id = ${entering}`;
    }
    return "activated" as const;
  });
}

/**
 * Deletes one inactive version and records it in the audit log in the same transaction.
 * The active version is never deleted, and an unknown id changes nothing.
 */
export async function deleteVersion(sql: Sql, id: number): Promise<DeleteResult> {
  return sql.begin(async (tx) => {
    const gone = await tx<{ filename: string; sha256: string }[]>`
      delete from resume_pdfs where id = ${id} and not active returning filename, sha256`;
    const row = gone[0];
    if (row === undefined) {
      const left = await tx<{ id: string }[]>`select id from resume_pdfs where id = ${id}`;
      return left.length === 0 ? ("missing" as const) : ("active" as const);
    }
    await tx`insert into audit_events (action, subject_type, subject_id, detail)
      values ('resume.delete', 'resume_pdf', ${String(id)}, ${JSON.stringify({ filename: row.filename, sha256: row.sha256 })}::jsonb)`;
    return "deleted" as const;
  });
}

/** The digest, stored page count and check flag of the one active version, if any. */
export async function activeSummary(sql: Sql): Promise<ActiveInfo | undefined> {
  const rows = await sql<{ sha256: string; pages: number | null; sanitized: boolean }[]>`
    select sha256, pages, sanitized from resume_pdfs where active`;
  const row = rows[0];
  return row === undefined
    ? undefined
    : { sha256: row.sha256, pages: row.pages, sanitized: row.sanitized };
}
