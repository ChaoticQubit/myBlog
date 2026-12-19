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
 * Check every source pin of every essay the build publishes. The list comes
 * from `loadEssays`, so the build and this check never disagree, and any
 * content the loader refuses fails the check with the loader's own message.
 */
export async function checkPins(
  root: string,
  production: boolean,
  client: PinClientOptions = {},
): Promise<Failure[]> {
  let published: ReturnType<typeof loadEssays>["published"];
  try {
    const env = { VERCEL_ENV: production ? "production" : undefined };
    published = loadEssays({ root, env }).published;
  } catch (error) {
    return loadFailures(error);
  }
  const failures: Failure[] = [];
  for (const { file, front } of published) {
    for (const pin of front.session.sources) {
      const outcome = await verifyPin(pin, client);
      if (outcome.status !== "verified") {
        failures.push({ essay: file, pin: pin.id, reason: `${outcome.status}: ${outcome.reason}` });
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
