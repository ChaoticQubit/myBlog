import assert from "node:assert/strict";
import type { Connection } from "@myblog/db/client";
import type { PersonaFactState } from "@myblog/persona/eligibility";
import { cleanText } from "./github-sync.ts";

export const MAX_VOICE = 2000;
export const MAX_EXAMPLE = 500;
export const MAX_EXAMPLES = 8;
export const MAX_BOUNDARIES = 1000;
export const MAX_LABEL = 200;
export const MAX_BODY = 2000;
export const MAX_SOURCE = 300;

export type Failure = { ok: false; reason: string; status?: 400 | 409 };
export type Done = { ok: true };

export type VersionView = {
  id: number;
  voice: string;
  styleExamples: string[];
  boundaries: string;
  version: string;
};
export type FactStatus = "private" | "approved" | "expired" | "revoked";
export type FactView = {
  id: number;
  label: string;
  body: string;
  source: string | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  expiresOn: string | null;
  status: FactStatus;
  generation: number;
  version: string;
};
export type PersonaView = {
  draft: VersionView | null;
  published: {
    id: number;
    publishedAt: string;
    voice: string;
    styleExamples: string[];
    boundaries: string;
  } | null;
  facts: FactView[];
  aiEnabled: boolean;
};
export type PreviewRow = PersonaFactState & { id: number; label: string; body: string };

const VERSION_PATTERN = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?[+-]\d{2}(?::\d{2})?$/;
const ID_PATTERN = /^[1-9]\d{0,14}$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseId(value: unknown): number | null {
  return typeof value === "string" && ID_PATTERN.test(value) ? Number(value) : null;
}

function parseVersion(value: unknown): string | null {
  return typeof value === "string" && VERSION_PATTERN.test(value) ? value : null;
}

function parseDate(value: unknown): { ok: true; date: string | null } | { ok: false } {
  if (typeof value !== "string" || value.trim() === "") return { ok: true, date: null };
  const text = value.trim();
  const match = DATE_PATTERN.exec(text);
  if (match === null || Number(match[1]) < 1) return { ok: false };
  const parsed = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
    return { ok: false };
  }
  return { ok: true, date: text };
}

export type VoiceInput = {
  id: unknown;
  voice: unknown;
  styleExamples: unknown;
  boundaries: unknown;
  version: unknown;
};
export type ParsedVoice = {
  id: number | null;
  voice: string;
  styleExamples: string[];
  boundaries: string;
  version: string | null;
};

/**
 * Validates the voice form. Examples are one per line, flattened and bounded; blank lines are
 * dropped. Voice examples grant no factual authority, so nothing here touches a fact.
 */
export function parseVoice(input: VoiceInput): { ok: true; value: ParsedVoice } | Failure {
  const blank = input.id === undefined || input.id === null || input.id === "";
  const id = blank ? null : parseId(input.id);
  if (!blank && id === null) return { ok: false, reason: "unknown version" };
  const version = parseVersion(input.version);
  if (id !== null && version === null) {
    return { ok: false, reason: "the form has no valid version, reload the page", status: 400 };
  }
  const voice = cleanText(input.voice, MAX_VOICE);
  if (voice === null) return { ok: false, reason: "a voice description is required" };
  const lines = typeof input.styleExamples === "string" ? input.styleExamples.split(/\r?\n/) : [];
  const examples: string[] = [];
  for (const line of lines) {
    const flat = cleanText(line, MAX_EXAMPLE);
    if (flat !== null) examples.push(flat);
  }
  if (examples.length > MAX_EXAMPLES) {
    return { ok: false, reason: `at most ${MAX_EXAMPLES} voice examples` };
  }
  const boundaries = input.boundaries === "" ? "" : cleanText(input.boundaries, MAX_BOUNDARIES);
  if (boundaries === null) return { ok: false, reason: "boundaries must be text" };
  return { ok: true, value: { id, voice, styleExamples: examples, boundaries, version } };
}

export type FactInput = {
  id: unknown;
  label: unknown;
  body: unknown;
  source: unknown;
  effectiveFrom: unknown;
  effectiveTo: unknown;
  expiresOn: unknown;
  version: unknown;
};
export type ParsedFact = {
  id: number | null;
  label: string;
  body: string;
  source: string | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  expiresOn: string | null;
  version: string | null;
};

/** Validates one fact form. A label is the public-safe name that answers cite, so it is required. */
export function parseFact(input: FactInput): { ok: true; value: ParsedFact } | Failure {
  const blank = input.id === undefined || input.id === null || input.id === "";
  const id = blank ? null : parseId(input.id);
  if (!blank && id === null) return { ok: false, reason: "unknown fact" };
  const version = parseVersion(input.version);
  if (id !== null && version === null) {
    return { ok: false, reason: "the form has no valid version, reload the page", status: 400 };
  }
  const label = cleanText(input.label, MAX_LABEL);
  if (label === null) return { ok: false, reason: "a public-safe label is required" };
  const body = cleanText(input.body, MAX_BODY);
  if (body === null) return { ok: false, reason: "the fact text is required" };
  const source = input.source === "" ? null : cleanText(input.source, MAX_SOURCE);
  const from = parseDate(input.effectiveFrom);
  const to = parseDate(input.effectiveTo);
  const expires = parseDate(input.expiresOn);
  if (!from.ok || !to.ok || !expires.ok) return { ok: false, reason: "dates must be YYYY-MM-DD" };
  if (from.date !== null && to.date !== null && to.date <= from.date) {
    return { ok: false, reason: "the effective end must follow the effective start" };
  }
  return {
    ok: true,
    value: {
      id,
      label,
      body,
      source,
      effectiveFrom: from.date,
      effectiveTo: to.date,
      expiresOn: expires.date,
      version,
    },
  };
}

const stamp = (d: string | null): string | null => (d === null ? null : `${d}T00:00:00Z`);

function owner(connection: Connection): void {
  assert(connection.role === "owner_admin", "the persona must be handled as owner_admin");
}

type FactRow = {
  id: string;
  label: string;
  body: string;
  source: string | null;
  audience: "private" | "public";
  effective_from: Date | string | null;
  effective_to: Date | string | null;
  approved_at: Date | string | null;
  expires_at: Date | string | null;
  revoked_at: Date | string | null;
  generation: number;
  version: string;
};

/** A timestamp as a Date. Timestamps were observed arriving as text under bun, so all go through here. */
export function instant(value: Date | string | null): Date | null {
  if (value === null) return null;
  const date = new Date(value);
  assert(!Number.isNaN(date.getTime()), "the database returned an unreadable timestamp");
  return date;
}

const day = (d: Date | string | null): string | null =>
  instant(d)?.toISOString().slice(0, 10) ?? null;

function statusOf(row: FactRow, now: Date): FactStatus {
  if (row.revoked_at !== null) return "revoked";
  const expires = instant(row.expires_at);
  if (expires !== null && expires.getTime() <= now.getTime()) return "expired";
  if (row.audience === "public" && row.approved_at !== null) return "approved";
  return "private";
}

async function factRows(connection: Connection): Promise<FactRow[]> {
  return connection.sql<FactRow[]>`select id::text as id, label, body, source, audience,
      effective_from, effective_to, approved_at, expires_at, revoked_at, generation,
      updated_at::text as version
    from persona_facts order by id desc`;
}

/** Everything the persona screen shows. The draft is the newest unpublished version. */
export async function loadPersona(connection: Connection, now: Date): Promise<PersonaView> {
  owner(connection);
  const versions = await connection.sql<
    {
      id: string;
      voice: string;
      style_examples: string[];
      boundaries: string;
      published: boolean;
      published_at: string | null;
      version: string;
    }[]
  >`select id::text as id, voice, style_examples, boundaries, published, published_at::text as published_at,
      updated_at::text as version
    from persona_versions order by id desc`;
  const live = versions.find((v) => v.published);
  const draft = versions.find((v) => !v.published && Number(v.id) > Number(live?.id ?? 0));
  const setting = await connection.sql<{ value: unknown }[]>`
    select value from settings where key = 'ai_enabled'`;
  const rows = await factRows(connection);
  return {
    draft: draft
      ? {
          id: Number(draft.id),
          voice: draft.voice,
          styleExamples: draft.style_examples,
          boundaries: draft.boundaries,
          version: draft.version,
        }
      : null,
    published: live?.published_at
      ? {
          id: Number(live.id),
          publishedAt: live.published_at,
          voice: live.voice,
          styleExamples: live.style_examples,
          boundaries: live.boundaries,
        }
      : null,
    facts: rows.map((row) => ({
      id: Number(row.id),
      label: row.label,
      body: row.body,
      source: row.source,
      effectiveFrom: day(row.effective_from),
      effectiveTo: day(row.effective_to),
      expiresOn: day(row.expires_at),
      status: statusOf(row, now),
      generation: row.generation,
      version: row.version,
    })),
    aiEnabled: setting[0]?.value === true,
  };
}

/** The facts as the eligibility law sees them, for the grounded preview. */
export async function previewRows(connection: Connection): Promise<PreviewRow[]> {
  owner(connection);
  const rows = await factRows(connection);
  return rows.map((row) => ({
    id: Number(row.id),
    label: row.label,
    body: row.body,
    audience: row.audience,
    approvedAt: instant(row.approved_at),
    effectiveFrom: instant(row.effective_from),
    effectiveTo: instant(row.effective_to),
    expiresAt: instant(row.expires_at),
    revokedAt: instant(row.revoked_at),
    generation: row.generation,
  }));
}

/**
 * Saves the voice as the draft version: it edits the current draft, or starts one. The published
 * version is never edited. An edit applies only to the version the form was shown with.
 */
export async function saveVoice(
  connection: Connection,
  input: VoiceInput,
): Promise<Done | Failure> {
  owner(connection);
  const parsed = parseVoice(input);
  if (!parsed.ok) return parsed;
  const v = parsed.value;
  const examples = JSON.stringify(v.styleExamples);
  return connection.sql.begin(async (tx) => {
    let id = v.id;
    if (id === null) {
      const rows = await tx<{ id: string }[]>`insert into persona_versions
        (voice, style_examples, boundaries)
        values (${v.voice}, ${examples}::jsonb, ${v.boundaries}) returning id::text as id`;
      id = Number(rows[0]?.id);
    } else {
      const changed = await tx`update persona_versions set voice = ${v.voice},
        style_examples = ${examples}::jsonb, boundaries = ${v.boundaries}
        where id = ${id} and not published
          and id > coalesce((select max(id) from persona_versions where published), 0)
          and updated_at = ${v.version as string}::timestamptz`;
      if (changed.count !== 1) {
        return {
          ok: false as const,
          reason: "this draft changed since the page was shown, reload and apply your edit again",
          status: 409 as const,
        };
      }
    }
    await tx`insert into audit_events (action, subject_type, subject_id, detail)
      values ('persona.voice', 'persona_version', ${String(id)},
        ${JSON.stringify({ examples: v.styleExamples.length })}::jsonb)`;
    return { ok: true as const };
  });
}

/** Makes the draft the one published version; the previous one is unpublished first. */
export async function publishVersion(connection: Connection, id: unknown): Promise<Done | Failure> {
  owner(connection);
  const target = parseId(id);
  if (target === null) return { ok: false, reason: "unknown version" };
  return connection.sql.begin(async (tx) => {
    const draft = await tx`select 1 from persona_versions where id = ${target} and not published
      and id > coalesce((select max(id) from persona_versions where published), 0)`;
    if (draft.count !== 1) return { ok: false as const, reason: "unknown draft" };
    await tx`update persona_versions set published = false where published`;
    await tx`update persona_versions set published = true, published_at = now()
      where id = ${target}`;
    await tx`insert into audit_events (action, subject_type, subject_id)
      values ('persona.publish', 'persona_version', ${String(target)})`;
    return { ok: true as const };
  });
}

/**
 * Adds or edits a fact. A new fact is private and unapproved. Editing the text of an approved
 * fact withdraws its approval and bumps the generation, so a changed claim is never answered
 * under the approval of the old one. A revoked fact cannot be edited.
 */
export async function saveFact(connection: Connection, input: FactInput): Promise<Done | Failure> {
  owner(connection);
  const parsed = parseFact(input);
  if (!parsed.ok) return parsed;
  const v = parsed.value;
  return connection.sql.begin(async (tx) => {
    let id = v.id;
    if (id === null) {
      const rows = await tx<{ id: string }[]>`insert into persona_facts
        (label, body, source, effective_from, effective_to, expires_at)
        values (${v.label}, ${v.body}, ${v.source}, ${stamp(v.effectiveFrom)}::timestamptz,
          ${stamp(v.effectiveTo)}::timestamptz, ${stamp(v.expiresOn)}::timestamptz)
        returning id::text as id`;
      id = Number(rows[0]?.id);
    } else {
      const changed = await tx`update persona_facts set label = ${v.label}, body = ${v.body},
        source = ${v.source}, effective_from = ${stamp(v.effectiveFrom)}::timestamptz,
        effective_to = ${stamp(v.effectiveTo)}::timestamptz,
        expires_at = ${stamp(v.expiresOn)}::timestamptz,
        audience = 'private', approved_at = null, generation = generation + 1
        where id = ${id} and revoked_at is null
          and updated_at = ${v.version as string}::timestamptz`;
      if (changed.count !== 1) {
        const known = await tx<{ revoked_at: Date | null }[]>`
          select revoked_at from persona_facts where id = ${id}`;
        if (known.count === 0) return { ok: false as const, reason: "unknown fact" };
        if (known[0]?.revoked_at !== null) {
          return { ok: false as const, reason: "a revoked fact cannot be edited" };
        }
        return {
          ok: false as const,
          reason: "this fact changed since the page was shown, reload and apply your edit again",
          status: 409 as const,
        };
      }
      await tx`delete from search_passages where source_type = 'fact' and source_id = ${String(id)}`;
    }
    await tx`insert into audit_events (action, subject_type, subject_id)
      values ('persona.fact.save', 'persona_fact', ${String(id)})`;
    return { ok: true as const };
  });
}

/**
 * Allows a fact in public AI answers. Only the explicit checkbox value counts; a revoked or
 * already expired fact cannot be approved, and the fact must be the version the form showed.
 */
export async function approveFact(
  connection: Connection,
  input: { id: unknown; allow: unknown; version: unknown },
): Promise<Done | Failure> {
  owner(connection);
  if (input.allow !== "on") {
    return { ok: false, reason: "tick Allow in public AI answers to approve", status: 400 };
  }
  const id = parseId(input.id);
  const version = parseVersion(input.version);
  if (id === null || version === null) return { ok: false, reason: "unknown fact", status: 400 };
  return connection.sql.begin(async (tx) => {
    const changed = await tx`update persona_facts set audience = 'public', approved_at = now()
      where id = ${id} and revoked_at is null and (expires_at is null or expires_at > now())
        and updated_at = ${version}::timestamptz`;
    if (changed.count !== 1) {
      return {
        ok: false as const,
        reason: "the fact is revoked, expired, unknown or changed since the page was shown",
        status: 409 as const,
      };
    }
    await tx`insert into audit_events (action, subject_type, subject_id)
      values ('persona.fact.approve', 'persona_fact', ${String(id)})`;
    return { ok: true as const };
  });
}

/**
 * Withdraws a fact for good. In one transaction it stamps the revocation, makes the fact private,
 * bumps the generation and deletes the fact's search passages, so nothing derived from it
 * outlives the click. A revoked fact is never reinstated.
 */
export async function revokeFact(connection: Connection, id: unknown): Promise<Done | Failure> {
  owner(connection);
  const target = parseId(id);
  if (target === null) return { ok: false, reason: "unknown fact", status: 400 };
  return connection.sql.begin(async (tx) => {
    const known = await tx`select 1 from persona_facts where id = ${target}`;
    if (known.count !== 1) return { ok: false as const, reason: "unknown fact" };
    await tx`update persona_facts set revoked_at = coalesce(revoked_at, now()),
      audience = 'private', generation = generation + 1 where id = ${target}`;
    await tx`delete from search_passages where source_type = 'fact' and source_id = ${String(target)}`;
    await tx`insert into audit_events (action, subject_type, subject_id)
      values ('persona.fact.revoke', 'persona_fact', ${String(target)})`;
    return { ok: true as const };
  });
}

/** Switches public AI answers on or off; only the checkbox value turns them on. */
export async function setAiEnabled(
  connection: Connection,
  enabled: unknown,
): Promise<Done | Failure> {
  owner(connection);
  if (enabled !== null && enabled !== undefined && enabled !== "on") {
    return { ok: false, reason: "the AI value is not recognised", status: 400 };
  }
  const on = enabled === "on";
  return connection.sql.begin(async (tx) => {
    await tx`insert into settings (key, value, public) values ('ai_enabled', ${JSON.stringify(on)}::jsonb, true)
      on conflict (key) do update set value = excluded.value, updated_at = now()`;
    await tx`insert into audit_events (action, subject_type, subject_id, detail)
      values ('persona.ai', 'setting', 'ai_enabled', ${JSON.stringify({ enabled: on })}::jsonb)`;
    return { ok: true as const };
  });
}
