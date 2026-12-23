import assert from "node:assert/strict";
import { type Block, type Doc, type Inline, walk } from "@myblog/blocks/model";
import { isSafeHref, MAX_PROBLEMS, type Problem, parseDoc } from "@myblog/blocks/parse";
import { FEATURE_IDS, parseFeatures } from "./features";
import {
  type ArticleData,
  type ArticleNote,
  COLOR_MODES,
  CONTACT_KINDS,
  type ItemData,
  type ItemKind,
  PROJECT_STATUSES,
  RESUME_KINDS,
  SHELF_KINDS,
  UNFINISHED_STATUSES,
  UPDATE_KINDS,
} from "./kinds";

export type ParseItemResult<K extends ItemKind> =
  | { readonly ok: true; readonly data: ItemData[K] }
  | { readonly ok: false; readonly problems: readonly Problem[] };

const MAX_LIST = 50;
const MAX_LINKS = 10;
const MAX_URL = 2_000;
const MAX_LONG_TEXT = 200_000;
const MAX_ORDER = 1_000_000;

class Halt extends Error {}

class Run {
  readonly problems: Problem[] = [];

  report(path: string, reason: string): void {
    this.problems.push({ path, reason });
    if (this.problems.length >= MAX_PROBLEMS) throw new Halt();
  }
}

type Read<T> = (value: unknown, path: string, run: Run) => T;
type Shape = Record<string, Read<unknown>>;
type Out<R extends Shape, O extends Shape> = { [K in keyof R]: ReturnType<R[K]> } & {
  [K in keyof O]?: ReturnType<O[K]>;
};

const at = (path: string, key: string) => (path === "" ? key : `${path}.${key}`);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const own = (value: object, key: string): unknown =>
  Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined;

/**
 * An object with exactly these keys: any other key is a problem, so nothing private slips in.
 */
function object<R extends Shape, O extends Shape = Record<never, never>>(
  required: R,
  optional?: O,
): Read<Out<R, O>> {
  const extra: Shape = optional ?? {};
  return (value, path, run) => {
    const out: Record<string, unknown> = {};
    if (!isObject(value)) {
      run.report(path, "must be an object");
      return out as Out<R, O>;
    }
    for (const key of Object.keys(value)) {
      if (Object.hasOwn(required, key) || Object.hasOwn(extra, key)) continue;
      run.report(at(path, key.slice(0, 40)), "is an unknown key");
    }
    for (const [key, read] of Object.entries(required)) {
      out[key] = read(own(value, key), at(path, key), run);
    }
    for (const [key, read] of Object.entries(extra)) {
      const found = own(value, key);
      if (found !== undefined) out[key] = read(found, at(path, key), run);
    }
    return out as Out<R, O>;
  };
}

/**
 * An object whose `tag` field picks one reader out of the table.
 */
function tagged<T>(tag: string, table: Record<string, Read<T>>): Read<T> {
  return (value, path, run) => {
    const name = isObject(value) ? own(value, tag) : undefined;
    const read = typeof name === "string" && Object.hasOwn(table, name) ? table[name] : undefined;
    if (read !== undefined) return read(value, path, run);
    run.report(at(path, tag), `must be one of ${Object.keys(table).join(", ")}`);
    return {} as T;
  };
}

function list<T>(item: Read<T>, max: number): Read<T[]> {
  return (value, path, run) => {
    if (!Array.isArray(value) || value.length > max) {
      run.report(path, `must be a list of at most ${max}`);
      return [];
    }
    return Array.from(value, (entry, index) => item(entry, `${path}[${index}]`, run));
  };
}

function matching(test: (text: string) => boolean, reason: string): Read<string> {
  return (value, path, run) => {
    if (typeof value === "string" && test(value)) return value;
    run.report(path, reason);
    return "";
  };
}

const CONTROL = /\p{Cc}/u;
const NOT_BLANK = /\S/;

function clean(text: string, max: number): boolean {
  return text.length <= max && text.isWellFormed() && !CONTROL.test(text);
}

const line = (max: number) =>
  matching(
    (text) => NOT_BLANK.test(text) && clean(text, max),
    `must be one line of 1 to ${max} characters`,
  );

const prose = (max: number, min: 0 | 1 = 1) =>
  matching(
    (text) =>
      (min === 0 || NOT_BLANK.test(text)) &&
      text.length <= max &&
      clean(text.replace(/[\n\r\t]/g, ""), max),
    `must be text of ${min} to ${max} characters`,
  );

const pattern = (regex: RegExp, max: number, reason: string) =>
  matching((text) => text.length <= max && regex.test(text), reason);

const link = matching(
  (text) => clean(text, MAX_URL) && isSafeHref(text),
  "must be an http, https or mailto URL or a site path, without credentials",
);

const secureLink = matching(
  (text) => clean(text, MAX_URL) && isSafeHref(text) && URL.parse(text)?.protocol === "https:",
  "must be an https URL without credentials",
);

const slug = pattern(/^[a-z0-9]+(-[a-z0-9]+)*$/, 80, "must be a slug of at most 80 characters");
const key = line(100);
const noteKey = pattern(/^[a-z0-9]+(-[a-z0-9]+)*$/, 100, "must be a lowercase label");
const hash = pattern(/^[0-9a-f]{64}$/, 64, "must be a sha256 in lowercase hex");

function oneOf<const T>(allowed: readonly T[]): Read<T> {
  return (value, path, run) => {
    const found = allowed.find((item) => item === value);
    if (found !== undefined) return found;
    run.report(path, `must be one of ${allowed.join(", ")}`);
    return allowed[0] as T;
  };
}

const flag: Read<boolean> = (value, path, run) => {
  if (typeof value !== "boolean") run.report(path, "must be true or false");
  return value === true;
};

function integer(min: number, max: number): Read<number> {
  return (value, path, run) => {
    if (typeof value === "number" && Number.isInteger(value) && value >= min && value <= max) {
      return value;
    }
    run.report(path, `must be a whole number from ${min} to ${max}`);
    return min;
  };
}

/**
 * True when the text is a day or instant that survives a round trip through Date.
 */
function isReal(text: string, length: number): boolean {
  const time = Date.parse(text);
  return (
    !Number.isNaN(time) &&
    new Date(time).toISOString().slice(0, length) === text.slice(0, length) &&
    text >= "1900" &&
    text < "3000"
  );
}

const day = matching(
  (text) => /^\d{4}-\d{2}-\d{2}$/.test(text) && isReal(text, 10),
  "must be a real day as YYYY-MM-DD",
);
const instant = matching(
  (text) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(text) && isReal(text, 24),
  "must be a UTC instant as YYYY-MM-DDTHH:MM:SS.sssZ",
);
const PARTIAL_DAY = /^\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$/;
const partialDay = pattern(PARTIAL_DAY, 10, "must be YYYY, YYYY-MM or YYYY-MM-DD");
const endDay = matching(
  (text) => text === "present" || PARTIAL_DAY.test(text),
  "must be present, YYYY, YYYY-MM or YYYY-MM-DD",
);

/**
 * Runs a rule across fields, only once the fields themselves are sound.
 */
function check<T>(
  read: Read<T>,
  rule: (data: T, report: (key: string, reason: string) => void) => void,
): Read<T> {
  return (value, path, run) => {
    const before = run.problems.length;
    const data = read(value, path, run);
    if (run.problems.length === before) {
      rule(data, (name, reason) => run.report(at(path, name), reason));
    }
    return data;
  };
}

const repeats = (values: readonly unknown[]) => new Set(values).size !== values.length;

const docValue: Read<Doc> = (value, path, run) => {
  const result = parseDoc(value);
  if (result.ok) return result.doc;
  for (const problem of result.problems) {
    run.report(problem.path === "" ? path : at(path, problem.path), problem.reason);
  }
  return { version: 1, blocks: [] };
};

function noteRefs(content: readonly Inline[]): string[] {
  return content.flatMap((inline) => {
    if (inline.type === "note") return [inline.noteId];
    return inline.type === "link" ? noteRefs(inline.content) : [];
  });
}

/** The keys of every note the text refers to. */
export function citedIn(doc: Doc): Set<string> {
  const cited = new Set<string>();
  for (const visit of walk(doc.blocks)) {
    if (visit.kind !== "inline") continue;
    for (const id of noteRefs(visit.content)) cited.add(id);
  }
  return cited;
}

/**
 * A note's inline run, checked by the document parser as the only paragraph of a document.
 */
const inlineRun: Read<readonly Inline[]> = (value, path, run) => {
  const result = parseDoc({
    version: 1,
    blocks: [{ id: "note", type: "paragraph", content: value }],
  });
  if (!result.ok) {
    for (const problem of result.problems) {
      run.report(problem.path.replace("blocks[0].content", path), problem.reason);
    }
    return [];
  }
  const { content } = result.doc.blocks[0] as Extract<Block, { type: "paragraph" }>;
  if (content.length === 0 || noteRefs(content).length > 0) {
    run.report(path, "must hold text and no further note");
  }
  return content;
};

const output = object({ label: line(60), caption: line(300), text: prose(4_000) });

const outputs: Read<[ReturnType<typeof output>, ReturnType<typeof output>]> = (
  value,
  path,
  run,
) => {
  if (Array.isArray(value) && value.length === 2) {
    return [output(value[0], `${path}[0]`, run), output(value[1], `${path}[1]`, run)];
  }
  run.report(path, "must hold exactly two outputs");
  return [] as unknown as [ReturnType<typeof output>, ReturnType<typeof output>];
};

const note = tagged<ArticleNote>("kind", {
  text: object({ key: noteKey, kind: oneOf(["text"]), content: inlineRun }),
  source: object(
    { key: noteKey, kind: oneOf(["source"]), sourceKey: key },
    { content: inlineRun, excerpt: prose(2_000) },
  ),
  compare: object(
    {
      key: noteKey,
      kind: oneOf(["compare"]),
      title: line(200),
      explanation: prose(1_000),
      outputs,
    },
    { content: inlineRun },
  ),
});

const sourceLines = check(
  object({ start: integer(1, 2_147_483_647), end: integer(1, 2_147_483_647) }),
  ({ start, end }, report) => {
    if (start > end) report("end", "must not be before start");
  },
);

const sourcePath = matching(
  (text) =>
    clean(text, 1_000) &&
    !text.includes("\\") &&
    text.split("/").every((part) => part !== "" && part !== "." && part !== ".."),
  "must be a clean relative path",
);

const source = object(
  {
    key,
    owner: pattern(
      /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/,
      39,
      "must be a GitHub owner name",
    ),
    repo: pattern(
      /^(?!\.\.?$)(?!.*\.git$)[A-Za-z0-9._-]+$/,
      100,
      "must be a GitHub repository name",
    ),
    commit: pattern(/^[0-9a-f]{40}$/, 40, "must be 40 lowercase hex characters"),
    path: sourcePath,
    label: line(200),
    primary: flag,
  },
  { lines: sourceLines },
);

const update = object(
  {
    key: pattern(/^[a-z0-9]+(-[a-z0-9]+)*$/, 80, "must be a lowercase label"),
    date: day,
    kind: oneOf(UPDATE_KINDS),
    previous: prose(1_000),
    current: prose(1_000),
    reason: prose(1_000),
    links: list(link, MAX_LINKS),
  },
  { blockId: line(100) },
);

const articleSlug = matching(
  (text) =>
    text.length <= 80 &&
    /^[a-z0-9]+(-[a-z0-9]+)*$/.test(text) &&
    !["index", "feed", "page"].includes(text),
  "must be a slug the writing routes do not use",
);

const slugFields = {
  slug: articleSlug,
  previousSlugs: list(articleSlug, MAX_LIST),
};

function checkSlugs(
  data: { slug: string; previousSlugs: readonly string[] },
  report: (key: string, reason: string) => void,
): void {
  if (repeats([data.slug, ...data.previousSlugs])) {
    report("previousSlugs", "must not repeat a slug or list the current one");
  }
}

const published = check(
  object(
    {
      state: oneOf(["published"]),
      ...slugFields,
      title: line(200),
      summary: prose(500),
      tags: list(line(40), 20),
      publishedOn: day,
      body: docValue,
      notes: list(note, MAX_LIST),
      sources: list(source, MAX_LIST),
      updates: list(update, MAX_LIST),
      session: object({}, { book: line(200), film: line(200), game: line(200), note: prose(500) }),
      share: object(
        { noindex: flag },
        { title: line(200), description: prose(500), imageId: line(100) },
      ),
      projects: list(slug, MAX_LIST),
    },
    { updatedOn: day },
  ),
  (data, report) => {
    checkSlugs(data, report);
    if (data.updatedOn !== undefined && data.updatedOn < data.publishedOn) {
      report("updatedOn", "must not be before publishedOn");
    }
    const noteKeys = data.notes.map((item) => item.key);
    const sourceKeys = data.sources.map((item) => item.key);
    if (repeats(noteKeys)) report("notes", "must not repeat a key");
    if (repeats(sourceKeys)) report("sources", "must not repeat a key");
    if (repeats(data.updates.map((item) => item.key))) report("updates", "must not repeat a key");
    if (data.sources.filter((item) => item.primary).length > 1) {
      report("sources", "must mark at most one source as primary");
    }
    data.notes.forEach((item, index) => {
      if (item.kind === "source" && !sourceKeys.includes(item.sourceKey)) {
        report(`notes[${index}].sourceKey`, "names no source of this article");
      }
    });
    const cited = citedIn(data.body);
    data.notes.forEach((item, index) => {
      if (!cited.has(item.key)) report(`notes[${index}].key`, "is never cited in the body");
    });
    if ([...cited].some((id) => !noteKeys.includes(id))) {
      report("body", "cites a note the article does not have");
    }
  },
);

const withdrawn = check(object({ state: oneOf(["withdrawn"]), ...slugFields }), checkSlugs);

const handle = object({ label: line(100), url: link });
const profileHandle = object({ label: line(100), url: secureLink });
const order = integer(0, MAX_ORDER);

const READERS: { readonly [K in ItemKind]: Read<ItemData[K]> } = {
  article: tagged<ArticleData>("state", { published, withdrawn }),
  unfinished: object(
    {
      slug,
      title: line(200),
      question: prose(500),
      status: oneOf(UNFINISHED_STATUSES),
      lastTouched: day,
      evidence: list(link, MAX_LINKS),
      body: docValue,
    },
    { nextExperiment: prose(500), project: slug },
  ),
  project: object(
    {
      slug,
      title: line(300),
      status: oneOf(PROJECT_STATUSES),
      order,
      featured: flag,
      topics: list(line(100), MAX_LIST),
      links: list(handle, MAX_LIST),
    },
    {
      summary: prose(2_000),
      description: prose(MAX_LONG_TEXT),
      demoUrl: link,
      repositoryUrl: link,
      language: line(100),
    },
  ),
  shelf: check(
    object(
      { kind: oneOf(SHELF_KINDS), title: line(300), order },
      {
        creator: line(300),
        url: link,
        note: prose(2_000),
        startedOn: day,
        finishedOn: day,
      },
    ),
    ({ startedOn, finishedOn }, report) => {
      if (startedOn !== undefined && finishedOn !== undefined && finishedOn < startedOn) {
        report("finishedOn", "must not be before startedOn");
      }
    },
  ),
  resume: object(
    {
      kind: oneOf(RESUME_KINDS),
      title: line(2_000),
      evidence: list(object({ label: line(2_000), href: link }), MAX_LIST),
      order,
      updatedOn: day,
    },
    {
      organization: line(2_000),
      start: partialDay,
      end: endDay,
      description: prose(2_000),
    },
  ),
  resume_pdf: object({ blob: hash }),
  profile: object(
    { name: line(100), handles: list(profileHandle, MAX_LINKS), body: docValue },
    { shortBio: prose(300), longBio: prose(4_000) },
  ),
  contact: object({ kind: oneOf(CONTACT_KINDS), label: line(100), url: link, order }),
  fact: check(
    object(
      { label: line(200), body: prose(20_000) },
      { source: line(MAX_URL), effectiveFrom: instant, effectiveTo: instant },
    ),
    ({ effectiveFrom, effectiveTo }, report) => {
      if (
        effectiveFrom !== undefined &&
        effectiveTo !== undefined &&
        effectiveTo <= effectiveFrom
      ) {
        report("effectiveTo", "must be after effectiveFrom");
      }
    },
  ),
  voice: object({
    voice: prose(20_000),
    styleExamples: list(prose(4_000), MAX_LIST),
    boundaries: prose(20_000, 0),
  }),
  asset: check(
    object(
      {
        alt: prose(500, 0),
        variants: list(
          object({ width: integer(1, 10_000), height: integer(1, 10_000), blob: hash }),
          16,
        ),
      },
      { caption: prose(500) },
    ),
    ({ variants }, report) => {
      if (variants.length === 0) report("variants", "must hold at least one size");
      if (repeats(variants.map((variant) => variant.width))) {
        report("variants", "must not repeat a width");
      }
    },
  ),
  page: object({ slug, title: line(200), body: docValue }),
  site: object({
    name: line(100),
    origin: matching(
      (text) => isSafeHref(text) && URL.parse(text)?.origin === text,
      "must be an origin such as https://example.com",
    ),
    language: pattern(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/, 35, "must be a language tag"),
    features: (value, path, run) => {
      if (!isObject(value)) run.report(path, "must be an object");
      else {
        for (const id of FEATURE_IDS) {
          const stored = own(value, id);
          if (stored !== undefined) flag(stored, at(path, id), run);
        }
      }
      return parseFeatures(value ?? null);
    },
    templateId: slug,
    accent: pattern(/^#[0-9a-fA-F]{6}$/, 7, "must be a colour as #rrggbb"),
    colorMode: oneOf(COLOR_MODES),
    chatOpener: prose(500),
  }),
};

/**
 * The only way from a stored snapshot to a trusted value. Returns a fresh copy,
 * or the path and reason of what is wrong. References to other items are not
 * checked here: a release is validated as a whole.
 */
export function parseItem<K extends ItemKind>(kind: K, value: unknown): ParseItemResult<K> {
  assert.ok(Object.hasOwn(READERS, kind), `unknown item kind ${kind}`);
  const run = new Run();
  try {
    const data = (READERS[kind] as Read<ItemData[K]>)(value, "", run);
    if (run.problems.length === 0) return { ok: true, data };
  } catch (error) {
    if (!(error instanceof Halt)) throw error;
  }
  return { ok: false, problems: run.problems };
}
