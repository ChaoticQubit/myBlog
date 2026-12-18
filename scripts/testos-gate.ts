import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

type Result = { case_id: string; status: string };

const runsDir = join(process.cwd(), ".testy", "runs");
const ids = readdirSync(runsDir).sort();
const latest = ids.at(-1);
if (latest === undefined) {
  console.error("testos gate: no run found in .testy/runs");
  process.exit(1);
}

const runDir = join(runsDir, latest);
const results: Result[] = JSON.parse(readFileSync(join(runDir, "results.json"), "utf8"));
const run: { spent_usd: number } = JSON.parse(readFileSync(join(runDir, "run.json"), "utf8"));

const failed = results.filter((r) => r.status !== "pass").map((r) => r.case_id);
if (results.length === 0 || failed.length > 0) {
  console.error(`testos gate: failed steps: ${failed.join(", ") || "none ran"}`);
  process.exit(1);
}
if (run.spent_usd !== 0) {
  console.error(`testos gate: run spent ${run.spent_usd} USD, expected 0`);
  process.exit(1);
}
console.log(`testos gate: ${results.length} steps passed, spent 0 USD (${latest})`);
