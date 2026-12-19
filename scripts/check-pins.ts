import { join, resolve } from "node:path";
import { ContentError, loadEssays } from "../packages/content/src/load";
import { type PinClientOptions, verifyPin } from "../packages/content/src/resolve";

type Failure = { essay: string; pin: string; reason: string };

function loadFailures(error: unknown): Failure[] {
  const problems = error instanceof ContentError ? error.problems : [String(error)];
  return problems.map((problem) => {
    const split = problem.indexOf(": ");
    return split < 0
      ? { essay: "content/writing", pin: "-", reason: problem }
      : { essay: problem.slice(0, split), pin: "-", reason: problem.slice(split + 2) };
  });
}

/**
 * Check every source pin of every essay in real content, listed by `loadEssays` so the build and
 * this check never disagree. A tree with no real content, or `MYBLOG_CONTENT=fixtures` in `env`,
 * has nothing to check and makes no network call. It is never forced into production mode.
 */
export async function checkPins(
  root: string,
  client: PinClientOptions = {},
  env: { MYBLOG_CONTENT?: string } = {},
): Promise<Failure[]> {
  let content: ReturnType<typeof loadEssays>;
  try {
    content = loadEssays({ root, env: { MYBLOG_CONTENT: env.MYBLOG_CONTENT } });
  } catch (error) {
    return loadFailures(error).filter((failure) => !failure.essay.startsWith("fixtures/"));
  }
  if (content.origin !== "content") return [];
  const failures: Failure[] = [];
  for (const { file, front } of content.published) {
    for (const pin of front.session.sources) {
      const outcome = await verifyPin(pin, client);
      if (outcome.status !== "verified") {
        failures.push({ essay: file, pin: pin.id, reason: `${outcome.status}: ${outcome.reason}` });
      }
    }
  }
  return failures;
}

const DEPLOY_ENVS = ["production", "preview"];

if (import.meta.main) {
  const args = process.argv.slice(2);
  const deployOnly = args.includes("--deploy-only");
  const root = resolve(args.find((arg) => !arg.startsWith("--")) ?? join(import.meta.dir, ".."));
  if (deployOnly && !DEPLOY_ENVS.includes(process.env.VERCEL_ENV ?? "")) {
    console.log("check-pins: skipped, not a production or preview build");
    process.exit(0);
  }
  const failures = await checkPins(root, {}, { MYBLOG_CONTENT: process.env.MYBLOG_CONTENT });
  for (const failure of failures) {
    console.error(`${failure.essay} pin ${failure.pin}: ${failure.reason}`);
  }
  if (failures.length > 0) {
    console.error(`check-pins: ${failures.length} broken pin(s)`);
    process.exit(1);
  }
  console.log("check-pins: every pin verified");
}
