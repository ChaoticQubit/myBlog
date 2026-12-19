import type { Connection } from "@myblog/db/client";
import { activeIds, planActivation } from "./resume-active.ts";
import { inspectPdf } from "./resume-pdf.ts";

type Sql = Connection["sql"];

export type Version = {
  readonly id: number;
  readonly filename: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly uploadedAt: Date;
  readonly activatedAt: Date | null;
  readonly active: boolean;
  readonly pages: number | null;
};

export type UploadResult =
  | { readonly ok: true; readonly id: number; readonly pages: number }
  | { readonly ok: false; readonly reason: string };

export type ActivateResult = "activated" | "missing" | "unreadable";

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

/** Stores one inspected PDF as an inactive, unapproved version; a failed inspection stores nothing. */
export async function uploadVersion(
  sql: Sql,
  filename: string,
  bytes: Uint8Array,
): Promise<UploadResult> {
  const inspection = await inspectPdf(bytes);
  if (!inspection.ok) return inspection;
  const rows = await sql<{ id: string }[]>`
    insert into resume_pdfs (filename, content) values (${cleanFilename(filename)}, ${Buffer.from(bytes)})
    returning id`;
  return { ok: true, id: Number(rows[0]?.id), pages: inspection.pages };
}

/** Every version, newest first, with the page count read from the stored bytes. */
export async function listVersions(sql: Sql): Promise<Version[]> {
  const rows = await sql<
    {
      id: string;
      filename: string;
      size_bytes: number;
      sha256: string;
      uploaded_at: Date;
      activated_at: Date | null;
      active: boolean;
      content: Uint8Array;
    }[]
  >`select id, filename, size_bytes, sha256, uploaded_at, activated_at, active, content
    from resume_pdfs order by uploaded_at desc, id desc`;
  const out: Version[] = [];
  for (const row of rows) {
    const inspection = await inspectPdf(row.content);
    out.push({
      id: Number(row.id),
      filename: row.filename,
      sizeBytes: row.size_bytes,
      sha256: row.sha256,
      uploadedAt: row.uploaded_at,
      activatedAt: row.activated_at,
      active: row.active,
      pages: inspection.ok ? inspection.pages : null,
    });
  }
  return out;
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
 * index is not deferrable. A version whose bytes no longer open is never activated.
 */
export async function activateVersion(sql: Sql, id: number): Promise<ActivateResult> {
  return sql.begin(async (tx) => {
    const rows = await tx<{ id: string; active: boolean; content: Uint8Array }[]>`
      select id, active, content from resume_pdfs order by id for update`;
    const before = rows.map((row) => ({ id: Number(row.id), active: row.active }));
    const target = rows.find((row) => Number(row.id) === id);
    if (target === undefined) return "missing" as const;
    if (!(await inspectPdf(target.content)).ok) return "unreadable" as const;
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

/** The digest and page count of the one active version, or undefined when none is active. */
export async function activeSummary(
  sql: Sql,
): Promise<{ sha256: string; pages: number } | undefined> {
  const rows = await sql<{ sha256: string; content: Uint8Array }[]>`
    select sha256, content from resume_pdfs where active`;
  const row = rows[0];
  if (row === undefined) return undefined;
  const inspection = await inspectPdf(row.content);
  return inspection.ok ? { sha256: row.sha256, pages: inspection.pages } : undefined;
}
