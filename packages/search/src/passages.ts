import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { calendarDay } from "../../content/src/frontmatter";
import type { Essay } from "../../content/src/load";
import { type Heading, renderEssay } from "../../content/src/render";
import { RESUME_KINDS, type Resume, type ResumeEntry } from "../../content/src/resume";
import type { PublishedUnfinished } from "../../content/src/unfinished";
import { UPDATE_LABELS, updateAnchor } from "../../content/src/updates";

export const MAX_PASSAGE_CHARS = 1800;
export const URL_PATTERN = /^\/[^\s]*$/;
export const PASSAGE_KINDS = ["essay", "project", "update", "unfinished", "resume"] as const;

export type PassageKind = (typeof PASSAGE_KINDS)[number];

export type Passage = {
  readonly sourceType: PassageKind;
  readonly sourceId: string;
  readonly revision: string;
  readonly anchor: string;
  readonly url: string;
  readonly title: string;
  readonly text: string;
  readonly publishedOn: string | null;
};

export type PublicProject = {
  readonly slug: string;
  readonly title: string;
  readonly summary: string | null;
  readonly description: string | null;
  readonly language: string | null;
  readonly topics: readonly string[] | null;
};

export type Sources = {
  readonly essays: readonly Essay[];
  readonly unfinished: readonly PublishedUnfinished[];
  readonly resume?: Resume | undefined;
  readonly projects: readonly PublicProject[];
};

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeEntities(text: string): string {
  return text.replace(
    /&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]{2,6}));/gi,
    (whole, hex, dec, name) => {
      if (name !== undefined) return ENTITIES[name.toLowerCase()] ?? whole;
      const code = hex !== undefined ? Number.parseInt(hex, 16) : Number(dec);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code)
        : "";
    },
  );
}

function isHidden(code: number): boolean {
  return (
    (code < 0x20 && code !== 0x0a) ||
    (code >= 0x7f && code <= 0x9f) ||
    (code >= 0x200b && code <= 0x200f) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0xfeff
  );
}

/** Normalizes text for indexing: NFC, no control characters, single spaces, paragraphs kept. */
export function tidy(text: string): string {
  const shown = Array.from(
    text
      .normalize("NFC")
      .replace(/\r\n?/g, "\n")
      .replace(/[^\S\n]+/g, " "),
  )
    .filter((char) => !isHidden(char.codePointAt(0) as number))
    .join("");
  return shown
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Plain text of sanitized essay HTML. Block ends become line breaks, every tag is dropped and
 * entities are decoded last, so decoded angle brackets stay text and never become markup.
 */
export function plainText(html: string): string {
  const stripped = html
    .replace(/<\/(?:p|li|h[1-6]|pre|tr|blockquote|table|ul|ol)>/gi, "\n")
    .replace(/<\/t[dh]>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, "");
  return tidy(decodeEntities(stripped));
}

/** Splits at paragraph breaks into pieces of at most `max` characters; a long paragraph is cut. */
export function chunk(text: string, max: number = MAX_PASSAGE_CHARS): string[] {
  assert.ok(max >= 100, "a passage limit below 100 characters cannot hold a sentence");
  const pieces: string[] = [];
  let current = "";
  const push = () => {
    if (current !== "") pieces.push(current);
    current = "";
  };
  for (const paragraph of text.split(/\n{2,}/)) {
    let rest = paragraph;
    while (rest.length > max) {
      const cut = rest.lastIndexOf(" ", max);
      const at = cut > max / 2 ? cut : max;
      push();
      pieces.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    if (rest === "") continue;
    if (current !== "" && current.length + 2 + rest.length > max) push();
    current = current === "" ? rest : `${current}\n\n${rest}`;
  }
  push();
  for (const piece of pieces) assert.ok(piece.length <= max, "a passage chunk exceeds its limit");
  return pieces;
}

/** A short stable fingerprint of what a source says; it changes when the text does. */
export function revisionOf(...parts: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
}

function anchorFor(base: string, index: number): string {
  return index === 0 ? base : `${base}~${index + 1}`;
}

function split(
  base: Omit<Passage, "anchor" | "text" | "url">,
  anchor: string,
  url: string,
  text: string,
): Passage[] {
  return chunk(text).map((piece, index) => ({
    ...base,
    anchor: anchorFor(anchor, index),
    url,
    text: piece,
  }));
}

function sections(html: string, headings: readonly Heading[]): { id: string; html: string }[] {
  const marks: { id: string; at: number }[] = [];
  let from = 0;
  for (const heading of headings) {
    const at = html.indexOf(`id="${heading.id}"`, from);
    assert.ok(at >= 0, `rendered html lost heading ${heading.id}`);
    const open = html.lastIndexOf("<h", at);
    marks.push({ id: heading.id, at: open });
    from = at + 1;
  }
  const parts = [{ id: "", html: html.slice(0, marks[0]?.at ?? html.length) }];
  marks.forEach((mark, index) => {
    parts.push({ id: mark.id, html: html.slice(mark.at, marks[index + 1]?.at ?? html.length) });
  });
  return parts;
}

/** Passages of one published essay: summary and intro, each section, and the footnotes. */
export async function essayPassages(essay: Essay): Promise<Passage[]> {
  const { front } = essay;
  assert.equal(front.status, "published", "only a published essay may be indexed");
  const rendered = await renderEssay(essay.body);
  const html = rendered.html.replace(/<section data-footnotes[\s\S]*?<\/section>/, "");
  const revision = revisionOf(front.slug, front.title, front.summary, front.tags, essay.body);
  const base = {
    sourceType: "essay" as const,
    sourceId: front.slug,
    revision,
    title: front.title,
    publishedOn: front.date === undefined ? null : calendarDay(front.date),
  };
  const page = `/writing/${front.slug}`;
  const out: Passage[] = [];
  for (const part of sections(html, rendered.headings)) {
    const body = plainText(part.html);
    const lead = part.id === "" ? [front.summary, front.tags.join(", ")] : [];
    const text = tidy([...lead, body].filter((piece) => piece !== "").join("\n\n"));
    if (text === "") continue;
    out.push(...split(base, part.id, part.id === "" ? page : `${page}#${part.id}`, text));
  }
  const notes = tidy(rendered.footnotes.join("\n\n"));
  if (notes !== "") out.push(...split(base, "footnote-label", `${page}#footnote-label`, notes));
  return out;
}

/** One passage per dated update of a published essay, linked to the update on its page. */
export function updatePassages(essay: Essay): Passage[] {
  assert.equal(essay.front.status, "published", "only a published essay may be indexed");
  return essay.front.updates.flatMap((update) => {
    const anchor = updateAnchor(update.id);
    const text = tidy(
      `${UPDATE_LABELS[update.type]}. Before: ${update.previous}\n\nNow: ${update.current}\n\nWhy: ${update.reason}`,
    );
    return split(
      {
        sourceType: "update",
        sourceId: essay.front.slug,
        revision: revisionOf(essay.front.slug, update),
        title: essay.front.title,
        publishedOn: calendarDay(update.date),
      },
      anchor,
      `/writing/${essay.front.slug}#${anchor}`,
      text,
    );
  });
}

/** One passage set per unfinished note that is published; a hidden note is refused. */
export function unfinishedPassages(entry: PublishedUnfinished): Passage[] {
  assert.equal(entry.front.published, true, "only a published unfinished note may be indexed");
  const anchor = `unfinished-${entry.front.slug}`;
  const text = tidy(
    [entry.front.question, entry.body, entry.front.nextExperiment ?? ""]
      .filter((piece) => piece !== "")
      .join("\n\n"),
  );
  return split(
    {
      sourceType: "unfinished",
      sourceId: entry.front.slug,
      revision: revisionOf(entry.front, entry.body),
      title: entry.front.title,
      publishedOn: calendarDay(entry.front.lastTouched),
    },
    anchor,
    `/unfinished#${anchor}`,
    text,
  );
}

function entryLine(entry: ResumeEntry): string {
  const when =
    entry.start === undefined && entry.end === undefined
      ? ""
      : `${entry.start ?? ""} to ${entry.end ?? ""}`;
  const head = [entry.title, entry.organization, when]
    .filter((part) => part && part !== "")
    .join(", ");
  const evidence = entry.evidence.map((item) => item.label).join("; ");
  return [head, entry.description ?? "", evidence].filter((part) => part !== "").join(". ");
}

/** Public résumé text by section, with evidence labels but never evidence addresses. */
export function resumePassages(resume: Resume): Passage[] {
  const revision = revisionOf(resume.entries, resume.updated);
  return RESUME_KINDS.flatMap((kind) => {
    const lines = resume.entries.filter((entry) => entry.kind === kind).map(entryLine);
    if (lines.length === 0) return [];
    const anchor = `resume-${kind}`;
    return split(
      {
        sourceType: "resume",
        sourceId: "resume",
        revision,
        title: `Résumé, ${kind}`,
        publishedOn: null,
      },
      anchor,
      `/resume#${anchor}`,
      tidy(lines.join("\n\n")),
    );
  });
}

/** Passage of one project read from the public projects view. */
export function projectPassages(project: PublicProject): Passage[] {
  const extra = [
    project.language ?? "",
    project.topics && project.topics.length > 0 ? project.topics.join(", ") : "",
  ].filter((part) => part !== "");
  const text = tidy(
    [project.summary ?? "", project.description ?? "", extra.join(". ")]
      .filter((piece) => piece !== "")
      .join("\n\n") || project.title,
  );
  return split(
    {
      sourceType: "project",
      sourceId: project.slug,
      revision: revisionOf(project),
      title: project.title,
      publishedOn: null,
    },
    "",
    `/projects/${project.slug}`,
    text,
  );
}

export type FactForIndex = {
  readonly id: number;
  readonly label: string;
  readonly body: string;
  readonly generation: number;
};

export type FactPassage = Omit<Passage, "sourceType"> & {
  readonly sourceType: "fact";
  readonly generation: number;
};

/**
 * One passage per approved fact, keyed by source type `fact` and the fact id and stamped with the
 * fact's own generation, so a later change to the fact makes the stored passage stale at once.
 */
export function factPassages(facts: readonly FactForIndex[]): FactPassage[] {
  return facts.map((fact): FactPassage => {
    assert.ok(Number.isInteger(fact.id) && fact.id > 0, "a fact id is a positive integer");
    assert.ok(Number.isInteger(fact.generation) && fact.generation >= 1, "a generation is >= 1");
    const text = tidy(fact.body);
    assert.ok(text !== "" && tidy(fact.label) !== "", "a fact passage needs a label and text");
    return {
      sourceType: "fact",
      sourceId: String(fact.id),
      revision: "",
      anchor: "",
      url: "/",
      title: tidy(fact.label),
      text: text.slice(0, MAX_PASSAGE_CHARS),
      publishedOn: null,
      generation: fact.generation,
    };
  });
}

/** Every passage for the given public sources, with its invariants checked. */
export async function collectPassages(sources: Sources): Promise<Passage[]> {
  const all: Passage[] = [];
  for (const essay of sources.essays) {
    all.push(...(await essayPassages(essay)), ...updatePassages(essay));
  }
  for (const entry of sources.unfinished) all.push(...unfinishedPassages(entry));
  if (sources.resume !== undefined) all.push(...resumePassages(sources.resume));
  for (const project of sources.projects) all.push(...projectPassages(project));
  const seen = new Set<string>();
  for (const passage of all) {
    assert.match(passage.url, URL_PATTERN, "a passage url must be a site path");
    assert.ok(passage.text !== "" && passage.title !== "", "a passage needs a title and text");
    const key = [passage.sourceType, passage.sourceId, passage.revision, passage.anchor].join("\0");
    assert.ok(
      !seen.has(key),
      `two passages share the key ${passage.sourceType}/${passage.sourceId}#${passage.anchor}`,
    );
    seen.add(key);
  }
  return all;
}
