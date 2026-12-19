import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import oracleConfig from "../../../../testy-laws/oracle.toml";
import { numberProjects, referenceNumber } from "./numbering";

type Arg = { name: string; min: number; max: number };
type Law = { name: string; fn: string; args: Arg[]; examples: number[][] };

const ORACLE_URL = process.env.ORACLE_URL;
const NUM_RUNS = 300;

const law = (oracleConfig as { law: Law[] }).law.find((l) => l.name === "req_home_1__numbering");
if (law === undefined) throw new Error("oracle.toml has no req_home_1__numbering law");
const [posArg] = law.args;
if (posArg === undefined) throw new Error("req_home_1__numbering must declare pos");

function actualNumber(pos: number): number | undefined {
  const slugs = Array.from({ length: Math.max(pos, 4) }, (_, i) => `project-${i + 1}`);
  const slug = pos === 0 ? "absent" : `project-${pos}`;
  return referenceNumber(numberProjects(slugs), slug);
}

async function oracleAnswer(pos: number): Promise<string> {
  const url = `${ORACLE_URL}/call/${law?.fn}/${pos}`;
  const response = await fetch(url);
  const body = (await response.text()).trim();
  if (!response.ok) throw new Error(`oracle ${url} answered ${response.status}: ${body}`);
  return body;
}

async function expectAgreement(pos: number): Promise<void> {
  const answer = await oracleAnswer(pos);
  const match = /^REF (\d+)$/.exec(answer);
  if (answer !== "NONE" && match === null) {
    throw new Error(`law ${law?.name}: oracle answered ${answer} for pos ${pos}`);
  }
  const expected = match === null ? undefined : Number(match[1]);
  const actual = actualNumber(pos);
  if (actual !== expected) {
    throw new Error(`law ${law?.name}: number for pos ${pos} = ${actual}, oracle = ${answer}`);
  }
}

const title = ORACLE_URL
  ? `req_home_1__numbering conformance against ${ORACLE_URL}`
  : "req_home_1__numbering conformance (SKIPPED: ORACLE_URL is not set, start testos oracle serve)";

describe(title, () => {
  const run = ORACLE_URL ? test : test.skip;

  run("agrees with the oracle on every declared example", async () => {
    for (const [pos] of law.examples) {
      await expectAgreement(pos as number);
    }
    expect(law.examples.length).toBeGreaterThan(0);
  });

  run("agrees with the oracle on drawn positions within the declared range", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: posArg.min, max: posArg.max }), (pos) =>
        expectAgreement(pos),
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
