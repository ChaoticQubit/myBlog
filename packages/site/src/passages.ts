import assert from "node:assert/strict";
import { type Doc, inlineText, walk } from "@myblog/blocks/model";
import { outline } from "@myblog/blocks/outline";
import { plainText } from "@myblog/blocks/text";
import type { ArticleData, ArticleNote, ItemData, Snapshot } from "./kinds";

export const MAX_PASSAGE_CHARS = 1800;
export const MAX_PASSAGES = 500;
export const MAX_TITLE_CHARS = 500;
export const MAX_ANCHOR_CHARS = 200;

export type PassageSource =
  "essay" | "update" | "project" | "page" | "unfinished" | "resume" | "fact" | "shelf";

export type Passage = {
  readonly anchor: string;
  readonly sourceType: PassageSource;
  readonly sourceId: string;
  readonly url: string;
  readonly title: string;
  readonly text: string;
  readonly publishedOn: string | null;
  readonly effectiveFrom: string | null;
  readonly effectiveTo: string | null;
};

type Piece = Pick<Passage, "anchor" | "sourceType" | "sourceId" | "url" | "title" | "text"> &
  Partial<Pick<Passage, "publishedOn" | "effectiveFrom" | "effectiveTo">>;

const UPDATE_LABELS = { correction: "Correction", judgement: "Judgement" } as const;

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

function tidy(text: string): string {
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

function chunk(text: string): string[] {
  const pieces: string[] = [];
  let current = "";
  const push = () => {
    if (current !== "") pieces.push(current);
    current = "";
  };
  for (const paragraph of text.split(/\n{2,}/)) {
    let rest = paragraph;
    while (rest.length > MAX_PASSAGE_CHARS) {
      const cut = rest.lastIndexOf(" ", MAX_PASSAGE_CHARS);
      const at = cut > MAX_PASSAGE_CHARS / 2 ? cut : MAX_PASSAGE_CHARS;
      push();
      pieces.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    if (rest === "") continue;
    if (current !== "" && current.length + 2 + rest.length > MAX_PASSAGE_CHARS) push();
    current = current === "" ? rest : `${current}\n\n${rest}`;
  }
  push();
  return pieces;
}

const joined = (parts: readonly (string | undefined)[], by = "\n\n"): string =>
  parts.filter((part) => part !== undefined && part !== "").join(by);

function sections(doc: Doc, lead: readonly string[]): { anchor: string; text: string }[] {
  const { anchors } = outline(doc);
  const out = [{ anchor: "", parts: [...lead] }];
  for (const visit of walk(doc.blocks)) {
    if (visit.kind === "block") {
      if (visit.block.type !== "heading") continue;
      const anchor = anchors.get(visit.block.id);
      assert.ok(anchor !== undefined, "outline gives every heading an anchor");
      out.push({ anchor, parts: [] });
      continue;
    }
    out.at(-1)?.parts.push(visit.kind === "inline" ? inlineText(visit.content) : visit.value);
  }
  return out.map(({ anchor, parts }) => ({ anchor, text: joined(parts) }));
}

function noteText(note: ArticleNote): string {
  const content = note.content === undefined ? "" : inlineText(note.content);
  switch (note.kind) {
    case "text":
      return content;
    case "source":
      return joined([content, note.excerpt]);
    case "compare":
      return joined([
        note.title,
        note.explanation,
        content,
        ...note.outputs.map((output) => joined([output.label, output.caption, output.text], "\n")),
      ]);
  }
}

function citedNotes(doc: Doc, notes: readonly ArticleNote[]): string {
  const byKey = new Map(notes.map((note) => [note.key, note]));
  const cited = new Set<string>();
  for (const visit of walk(doc.blocks)) {
    if (visit.kind !== "inline") continue;
    inlineText(visit.content, (noteId) => {
      cited.add(noteId);
      return "";
    });
  }
  return joined(
    [...cited].map((key) => {
      const note = byKey.get(key);
      return note === undefined ? "" : noteText(note);
    }),
  );
}

function articlePieces(data: ArticleData): Piece[] {
  if (data.state === "withdrawn") return [];
  const page = `/writing/${data.slug}`;
  const base = {
    sourceType: "essay" as const,
    sourceId: data.slug,
    title: data.title,
    publishedOn: data.publishedOn,
  };
  const at = (anchor: string) => (anchor === "" ? page : `${page}#${anchor}`);
  return [
    ...sections(data.body, [data.summary, data.tags.join(", ")]).map((section) => ({
      ...base,
      ...section,
      url: at(section.anchor),
    })),
    {
      ...base,
      anchor: "footnote-label",
      url: at("footnote-label"),
      text: citedNotes(data.body, data.notes),
    },
    ...data.updates.map((update) => ({
      ...base,
      sourceType: "update" as const,
      publishedOn: update.date,
      anchor: `update_${update.key}`,
      url: at(`update_${update.key}`),
      text: `${UPDATE_LABELS[update.kind]}. Before: ${update.previous}\n\nNow: ${update.current}\n\nWhy: ${update.reason}`,
    })),
  ];
}

function unfinishedPiece(data: ItemData["unfinished"]): Piece {
  const anchor = `unfinished-${data.slug}`;
  return {
    anchor,
    sourceType: "unfinished",
    sourceId: data.slug,
    url: `/unfinished#${anchor}`,
    title: data.title,
    text: joined([data.question, plainText(data.body), data.nextExperiment]),
    publishedOn: data.lastTouched,
  };
}

function projectPiece(data: ItemData["project"]): Piece {
  const extra = joined([data.language, data.topics.join(", ")], ". ");
  return {
    anchor: "",
    sourceType: "project",
    sourceId: data.slug,
    url: `/projects/${data.slug}`,
    title: data.title,
    text: joined([data.summary, data.description, extra]) || data.title,
  };
}

function resumePiece(data: ItemData["resume"]): Piece {
  const when =
    data.start === undefined && data.end === undefined
      ? ""
      : `${data.start ?? ""} to ${data.end ?? ""}`;
  const head = joined([data.title, data.organization, when], ", ");
  const evidence = data.evidence.map((item) => item.label).join("; ");
  const anchor = `resume-${data.kind}`;
  return {
    anchor,
    sourceType: "resume",
    sourceId: "resume",
    url: `/resume#${anchor}`,
    title: `Résumé, ${data.kind}`,
    text: joined([head, data.description, evidence], ". "),
  };
}

function piecesOf(snapshot: Snapshot): Piece[] {
  switch (snapshot.kind) {
    case "article":
      return articlePieces(snapshot.data);
    case "unfinished":
      return [unfinishedPiece(snapshot.data)];
    case "project":
      return [projectPiece(snapshot.data)];
    case "resume":
      return [resumePiece(snapshot.data)];
    case "page": {
      const { slug, title, body } = snapshot.data;
      return sections(body, []).map((section) => ({
        ...section,
        sourceType: "page" as const,
        sourceId: slug,
        url: section.anchor === "" ? `/${slug}` : `/${slug}#${section.anchor}`,
        title,
      }));
    }
    case "fact": {
      const { label, body, effectiveFrom, effectiveTo } = snapshot.data;
      return [
        {
          anchor: "",
          sourceType: "fact",
          sourceId: snapshot.id,
          url: "/",
          title: label,
          text: body,
          effectiveFrom: effectiveFrom ?? null,
          effectiveTo: effectiveTo ?? null,
        },
      ];
    }
    case "shelf": {
      const { kind, title, creator, note } = snapshot.data;
      return [
        {
          anchor: "",
          sourceType: "shelf",
          sourceId: snapshot.id,
          url: "/shelf",
          title,
          text: joined([title, creator, kind, note], ". "),
        },
      ];
    }
    case "resume_pdf":
    case "profile":
    case "contact":
    case "voice":
    case "asset":
    case "site":
      return [];
    default:
      return assert.fail(`unknown item kind ${(snapshot as { kind: string }).kind}`);
  }
}

/**
 * The searchable passages of one snapshot, each under an anchor key unique within it. Text past
 * the passage limit is split, and passages past the per snapshot limit are dropped.
 */
export function passagesOf(snapshot: Snapshot): Passage[] {
  const out: Passage[] = [];
  const used = new Set<string>();
  for (const piece of piecesOf(snapshot)) {
    for (const text of chunk(tidy(piece.text))) {
      if (out.length === MAX_PASSAGES) return out;
      const base = piece.anchor.slice(0, MAX_ANCHOR_CHARS - 8);
      let anchor = base;
      for (let n = 2; used.has(anchor); n += 1) anchor = `${base}~${n}`;
      used.add(anchor);
      out.push({
        publishedOn: null,
        effectiveFrom: null,
        effectiveTo: null,
        ...piece,
        anchor,
        title: (tidy(piece.title) || piece.sourceId).slice(0, MAX_TITLE_CHARS),
        text,
      });
    }
  }
  return out;
}
