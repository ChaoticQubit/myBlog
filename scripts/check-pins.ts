import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseFrontMatter } from "../packages/content/src/render";
import { verifyPin } from "../packages/content/src/resolve";

type Failure = { essay: string; pin: string; reason: string };

function markdownFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => join(dir, name));
}

/**
 * Check every source pin of every published essay against GitHub, and of the
 * fixture essays outside production. Returns the failures, empty when sound.
 */
export async function checkPins(root: string, production: boolean): Promise<Failure[]> {
  const files = markdownFiles(join(root, "content", "writing")).map((file) => ({
    file,
    published: true,
  }));
  if (!production) {
    for (const file of markdownFiles(join(root, "fixtures", "essays"))) {
      files.push({ file, published: false });
    }
  }
  const failures: Failure[] = [];
  for (const { file, published } of files) {
    const essay = file.slice(root.length + 1);
    let front: ReturnType<typeof parseFrontMatter>["front"];
    try {
      front = parseFrontMatter(readFileSync(file, "utf8")).front;
    } catch (error) {
      failures.push({
        essay,
        pin: "-",
        reason: error instanceof Error ? error.message : "invalid",
      });
      continue;
    }
    if (published && front.status !== "published") continue;
    for (const pin of front.session.sources) {
      const outcome = await verifyPin(pin);
      if (outcome.status !== "verified") {
        failures.push({ essay, pin: pin.id, reason: `${outcome.status}: ${outcome.reason}` });
      }
    }
  }
  return failures;
}

if (import.meta.main) {
  const root = resolve(process.argv[2] ?? join(import.meta.dir, ".."));
  const production = process.env.VERCEL_ENV === "production";
  const failures = await checkPins(root, production);
  for (const failure of failures) {
    console.error(`${failure.essay} pin ${failure.pin}: ${failure.reason}`);
  }
  if (failures.length > 0) {
    console.error(`check-pins: ${failures.length} broken pin(s)`);
    process.exit(1);
  }
  console.log("check-pins: every pin verified");
}
