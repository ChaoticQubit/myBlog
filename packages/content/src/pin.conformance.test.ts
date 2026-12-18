import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import oracleConfig from "../../../testy-laws/oracle.toml";
import { isValidRange } from "./pin";

type Arg = { name: string; min: number; max: number };
type Law = { name: string; fn: string; args: Arg[]; examples: number[][] };

const ORACLE_URL = process.env.ORACLE_URL;
const NUM_RUNS = 300;

const law = (oracleConfig as { law: Law[] }).law.find((l) => l.name === "req_pin_1__line_range");
if (law === undefined) throw new Error("oracle.toml has no req_pin_1__line_range law");
const [startArg, endArg, countArg] = law.args;
if (startArg === undefined || endArg === undefined || countArg === undefined) {
  throw new Error("req_pin_1__line_range must declare start, end_line and line_count");
}

async function oracleAnswer(start: number, end: number, lineCount: number): Promise<string> {
  const url = `${ORACLE_URL}/call/${law?.fn}/${start}/${end}/${lineCount}`;
  const response = await fetch(url);
  const body = (await response.text()).trim();
  if (!response.ok) throw new Error(`oracle ${url} answered ${response.status}: ${body}`);
  return body;
}

async function expectAgreement(start: number, end: number, lineCount: number): Promise<void> {
  const answer = await oracleAnswer(start, end, lineCount);
  const expected = answer === "VALID";
  if (answer !== "VALID" && answer !== "INVALID") {
    throw new Error(
      `law ${law?.name}: oracle answered ${answer} for (${start}, ${end}, ${lineCount})`,
    );
  }
  const actual = isValidRange(start, end, lineCount);
  if (actual !== expected) {
    throw new Error(
      `law ${law?.name}: isValidRange(${start}, ${end}, ${lineCount}) = ${actual}, oracle = ${answer}`,
    );
  }
}

const title = ORACLE_URL
  ? `req_pin_1__line_range conformance against ${ORACLE_URL}`
  : "req_pin_1__line_range conformance (SKIPPED: ORACLE_URL is not set, start testos oracle serve)";

describe(title, () => {
  const run = ORACLE_URL ? test : test.skip;

  run("agrees with the oracle on every declared example", async () => {
    for (const [start, end, lineCount] of law.examples) {
      await expectAgreement(start as number, end as number, lineCount as number);
    }
    expect(law.examples.length).toBeGreaterThan(0);
  });

  run("agrees with the oracle on drawn inputs within the declared ranges", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: startArg.min, max: startArg.max }),
        fc.integer({ min: endArg.min, max: endArg.max }),
        fc.integer({ min: countArg.min, max: countArg.max }),
        (start, end, lineCount) => expectAgreement(start, end, lineCount),
      ),
      { numRuns: NUM_RUNS },
    );
  });

  run("agrees with the oracle near the boundaries", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 40 }),
        fc.integer({ min: -2, max: 2 }),
        fc.integer({ min: -2, max: 2 }),
        async (lineCount, startShift, endShift) => {
          const start = Math.max(0, 1 + startShift);
          const end = Math.max(0, lineCount + endShift);
          await expectAgreement(start, end, lineCount);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
