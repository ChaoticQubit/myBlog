import { type Dirent, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { assertNotProduction } from "../../../fixtures/guard";
import {
  type EssayFrontMatter,
  FrontMatterError,
  MAX_SOURCE_CHARS,
  parseFrontMatter,
} from "./frontmatter";

export type Essay = {
  readonly front: EssayFrontMatter;
  readonly body: string;
  readonly file: string;
};

export type ContentSet = {
  readonly published: readonly Essay[];
  readonly withdrawn: readonly string[];
  readonly redirects: ReadonlyMap<string, string>;
  readonly warnings: readonly string[];
  readonly origin: "content" | "fixtures";
};

export type LoadOptions = {
  readonly root: string;
  readonly env?: Record<string, string | undefined>;
};

const MAX_FILE_BYTES = MAX_SOURCE_CHARS * 4;
const ESSAY_FILE = /^(?!\.)(.+)\.(md|markdown)$/i;

/** Every problem found in the content, one line each. */
export class ContentError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`content is invalid:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
    this.name = "ContentError";
    this.problems = problems;
  }
}

function essayFiles(dir: string): string[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return entries
    .filter((entry) => entry.isFile() && ESSAY_FILE.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

function isRedirected(root: string, dir: string): boolean {
  try {
    return realpathSync(dir) !== join(realpathSync(root), "content", "writing");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

function readEssay(dir: string, name: string, label: string): Essay {
  const path = join(dir, name);
  if (statSync(path).size > MAX_FILE_BYTES)
    throw new Error(`file is larger than ${MAX_FILE_BYTES} bytes`);
  const text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path));
  const { front, body } = parseFrontMatter(text, { filename: name });
  const stem = ESSAY_FILE.exec(name)?.[1];
  if (stem !== front.slug) {
    throw new FrontMatterError("slug", `must equal the file name (${stem}), not ${front.slug}`);
  }
  return { front, body, file: `${label}/${name}` };
}

function readAll(dir: string, label: string, problems: string[]): Essay[] {
  const essays: Essay[] = [];
  for (const name of essayFiles(dir)) {
    try {
      essays.push(readEssay(dir, name, label));
    } catch (error) {
      const reason = error instanceof TypeError ? "is not valid UTF-8" : (error as Error).message;
      problems.push(`${label}/${name}: ${reason}`);
    }
  }
  return essays;
}

function checkSlugs(essays: readonly Essay[], problems: string[]): void {
  const owner = new Map<string, string>();
  for (const essay of essays) {
    const other = owner.get(essay.front.slug);
    if (other !== undefined) {
      problems.push(`${essay.file}: slug ${essay.front.slug} is already used by ${other}`);
    }
    owner.set(essay.front.slug, essay.file);
  }
  const claimed = new Map<string, string>();
  for (const essay of essays) {
    for (const old of essay.front.previousSlugs) {
      const live = owner.get(old);
      if (live !== undefined) {
        problems.push(`${essay.file}: previous slug ${old} collides with the slug of ${live}`);
      }
      const rival = claimed.get(old);
      if (rival !== undefined) {
        problems.push(`${essay.file}: previous slug ${old} is also claimed by ${rival}`);
      }
      claimed.set(old, essay.file);
    }
  }
}

function byNewest(a: Essay, b: Essay): number {
  const first = a.front.date ?? "";
  const second = b.front.date ?? "";
  if (first !== second) return first < second ? 1 : -1;
  return a.front.slug < b.front.slug ? -1 : 1;
}

/**
 * Read every essay from `content/writing` under `options.root`, never from
 * `drafts/`. A symbolic link at or above `content/writing` is refused. Drafts are
 * dropped from every public result. Published essays come newest first,
 * withdrawn slugs (the live one and its old ones) are listed for a 410, and
 * each old slug of a published essay maps to its live slug. Outside a
 * production build, an empty `content/writing` falls back to
 * `fixtures/essays`. `MYBLOG_CONTENT=fixtures` forces that source whatever
 * `content/writing` holds, and a production build refuses it. A production
 * build with no essays is an empty set. Any invalid file, duplicate slug or colliding old slug
 * throws one ContentError that lists them all.
 */
export function loadEssays(options: LoadOptions): ContentSet {
  const problems: string[] = [];
  let origin: ContentSet["origin"] = "content";
  const contentDir = join(options.root, "content", "writing");
  if (isRedirected(options.root, contentDir)) {
    throw new ContentError(["content/writing: must not be or sit below a symbolic link"]);
  }
  const env = options.env ?? process.env;
  const source = env.MYBLOG_CONTENT;
  if (source !== undefined && source !== "" && source !== "fixtures") {
    throw new Error(`MYBLOG_CONTENT must be "fixtures" or unset, not ${source}`);
  }
  const forced = source === "fixtures";
  let essays = forced ? [] : readAll(contentDir, "content/writing", problems);
  const emptyContent = essays.length === 0 && problems.length === 0;
  if (forced || (emptyContent && env.VERCEL_ENV !== "production")) {
    assertNotProduction(env);
    origin = "fixtures";
    essays = readAll(join(options.root, "fixtures", "essays"), "fixtures/essays", problems);
  }
  checkSlugs(essays, problems);
  if (problems.length > 0) throw new ContentError(problems);

  const published = essays.filter((essay) => essay.front.status === "published").sort(byNewest);
  const withdrawn = essays
    .filter((essay) => essay.front.status === "withdrawn")
    .flatMap((essay) => [essay.front.slug, ...essay.front.previousSlugs])
    .sort();
  const redirects = new Map(
    published.flatMap((essay) =>
      essay.front.previousSlugs.map((old): [string, string] => [old, essay.front.slug]),
    ),
  );
  const warnings = essays.flatMap((essay) =>
    essay.front.unknownKeys.map((key) => `${essay.file}: unknown key ${key}`),
  );
  return { published, withdrawn, redirects, warnings, origin };
}
