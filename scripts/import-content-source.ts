import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { decodeProfileBytes, loadProfile } from "../packages/content/src/about";
import { ContentError, loadEssays } from "../packages/content/src/load";
import { loadResume } from "../packages/content/src/resume";
import { loadUnfinished } from "../packages/content/src/unfinished";
import {
  article,
  ImportError,
  type Item,
  type Link,
  Notices,
  privacy,
  profile,
  resume,
  unfinished,
} from "./import-content-items";

export type Source = {
  readonly items: readonly Item[];
  readonly links: readonly Link[];
  readonly warnings: readonly string[];
};

type Mode = "content" | "fixtures";
type Where = { readonly root: string; readonly mode: Mode; readonly dir: string };

const ENTRY_FILE = /^(?!\.)(.+)\.(md|markdown)$/i;

const firstLine = (text: string) => (text.split("\n")[0] ?? "").slice(0, 300);

function locate(from: string): Where {
  const dir = resolve(from);
  const mode = basename(dir);
  if (mode !== "content" && mode !== "fixtures") {
    throw new ImportError(`--from must be a folder named content or fixtures, not ${mode}`);
  }
  let found = false;
  try {
    found = lstatSync(dir).isDirectory();
  } catch {
    found = false;
  }
  if (!found) throw new ImportError(`--from is not a folder: ${dir}`);
  return { root: dirname(dir), mode, dir };
}

function decode(path: string, label: string): string {
  try {
    return decodeProfileBytes(readFileSync(path), label);
  } catch (error) {
    if (error instanceof ContentError) throw error;
    throw new ContentError([`${label}: ${(error as Error).message}`]);
  }
}

function markdownFiles(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && ENTRY_FILE.test(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function everyFile(dir: string, prefix = ""): string[] {
  return readdirSync(join(dir, prefix), { withFileTypes: true })
    .flatMap((entry) => {
      const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      return entry.isDirectory() ? everyFile(dir, path) : [path];
    })
    .filter((path) => basename(path) !== ".DS_Store")
    .sort();
}

function regularFile(path: string, label: string): boolean {
  try {
    if (!lstatSync(path).isFile()) {
      throw new ContentError([`${label}: must be a regular file, not a link`]);
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

function reasons(file: string, error: unknown): string[] {
  if (error instanceof ContentError) return error.problems.map(firstLine);
  return [`${file}: ${firstLine((error as Error).message)}`];
}

/**
 * Reads a content folder into the rows it becomes. It only reads. Any file that cannot be read
 * throws one ImportError naming each of them, so nothing is written for a partly readable folder.
 */
export function readSource(from: string): Source {
  const { root, mode, dir } = locate(from);
  const env = mode === "fixtures" ? { MYBLOG_CONTENT: "fixtures" } : { VERCEL_ENV: "production" };
  const notices = new Notices();
  const items: Item[] = [];
  const links: Link[] = [];
  const problems: string[] = [];
  const used = new Set<string>();
  const attempt = <T>(file: string, work: () => T): T | undefined => {
    try {
      return work();
    } catch (error) {
      problems.push(...reasons(file, error));
      return undefined;
    }
  };

  const essayDir = mode === "fixtures" ? "essays" : "writing";
  const essays = attempt(`${mode}/${essayDir}`, () => loadEssays({ root, env }));
  for (const warning of essays?.warnings ?? []) notices.all.push(`${warning} is not imported`);
  for (const name of essays ? markdownFiles(join(dir, essayDir)) : []) {
    used.add(`${essayDir}/${name}`);
    const file = `${mode}/${essayDir}/${name}`;
    const found = attempt(file, () =>
      article(notices, file, decode(join(dir, essayDir, name), file), name),
    );
    if (found === undefined) continue;
    items.push(found[0]);
    links.push(...found[1]);
  }

  const shelf = attempt(`${mode}/unfinished`, () => loadUnfinished({ root, env }));
  for (const warning of shelf?.warnings ?? []) notices.all.push(`${warning} is not imported`);
  for (const name of shelf ? markdownFiles(join(dir, "unfinished")) : []) {
    used.add(`unfinished/${name}`);
    const file = `${mode}/unfinished/${name}`;
    const found = attempt(file, () =>
      unfinished(notices, file, decode(join(dir, "unfinished", name), file)),
    );
    if (found !== undefined) items.push(found);
  }

  const aboutFile = `${mode}/about.md`;
  const loaded = attempt(aboutFile, () => loadProfile({ root, env }));
  if (loaded?.name !== undefined) {
    used.add("about.md");
    const found = attempt(aboutFile, () =>
      profile(notices, aboutFile, decode(join(dir, "about.md"), aboutFile), loaded),
    );
    if (found !== undefined) items.push(found);
  }

  const resumeFile = `${mode}/resume.yaml`;
  const cv = attempt(resumeFile, () => loadResume({ root, env }));
  if (cv !== undefined) {
    used.add("resume.yaml");
    const found = attempt(resumeFile, () =>
      resume(notices, resumeFile, decode(join(dir, "resume.yaml"), resumeFile), cv, loaded?.name),
    );
    if (found !== undefined) items.push(found);
  }

  const privacyFile = `${mode}/privacy.md`;
  const page = attempt(privacyFile, () => {
    const path = join(dir, "privacy.md");
    if (!regularFile(path, privacyFile)) return undefined;
    used.add("privacy.md");
    return privacy(notices, privacyFile, decode(path, privacyFile));
  });
  if (page !== undefined) items.push(page);

  for (const path of attempt(mode, () => everyFile(dir)) ?? []) {
    if (!used.has(path)) notices.add(`${mode}/${path}`, "not imported: no loader reads this file");
  }
  if (problems.length > 0) {
    throw new ImportError(`nothing was written:\n${problems.map((p) => `- ${p}`).join("\n")}`);
  }
  return { items, links, warnings: notices.all };
}
