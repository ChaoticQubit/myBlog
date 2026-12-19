import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import oracleConfig from "../../../testy-laws/oracle.toml";
import { activeIds, planActivation, type VersionRow } from "./resume-active.ts";

type Arg = { name: string; min: number; max: number };
type Law = { name: string; fn: string; args: Arg[]; examples: number[][] };

const ORACLE_URL = process.env.ORACLE_URL;
const NUM_RUNS = 300;

const law = (oracleConfig as { law: Law[] }).law.find((l) => l.name === "req_resume_1__one_active");
if (law === undefined) throw new Error("oracle.toml has no req_resume_1__one_active law");
const [totalArg, curArg, posArg] = law.args;
if (totalArg === undefined || curArg === undefined || posArg === undefined) {
  throw new Error("req_resume_1__one_active must declare total, cur and pos");
}

function actualActive(total: number, cur: number, pos: number): number[] {
  const rows: VersionRow[] = Array.from({ length: total }, (_, i) => ({
    id: i + 1,
    active: i + 1 === cur,
  }));
  return activeIds(planActivation(rows, pos));
}

async function oracleAnswer(total: number, cur: number, pos: number): Promise<string> {
  const url = `${ORACLE_URL}/call/${law?.fn}/${total}/${cur}/${pos}`;
  const response = await fetch(url);
  const body = (await response.text()).trim();
  if (!response.ok) throw new Error(`oracle ${url} answered ${response.status}: ${body}`);
  return body;
}

async function expectAgreement(total: number, cur: number, pos: number): Promise<void> {
  const answer = await oracleAnswer(total, cur, pos);
  const match = /^ACTIVE (\d+)$/.exec(answer);
  if (answer !== "NONE" && match === null) {
    throw new Error(`law ${law?.name}: oracle answered ${answer} for ${total} ${cur} ${pos}`);
  }
  const expected = match === null ? [] : [Number(match[1])];
  const actual = actualActive(total, cur, pos);
  if (actual.join(",") !== expected.join(",")) {
    throw new Error(
      `law ${law?.name}: active ids for ${total} ${cur} ${pos} = [${actual}], oracle = ${answer}`,
    );
  }
}

const title = ORACLE_URL
  ? `req_resume_1__one_active conformance against ${ORACLE_URL}`
  : "req_resume_1__one_active conformance (SKIPPED: ORACLE_URL is not set, start testos oracle serve)";

describe(title, () => {
  const run = ORACLE_URL ? test : test.skip;
  run("agrees with the oracle on every declared example", async () => {
    for (const [total, cur, pos] of law.examples) {
      await expectAgreement(total as number, cur as number, pos as number);
    }
    expect(law.examples.length).toBeGreaterThan(0);
  });
  run("agrees with the oracle on drawn states within the declared ranges", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: totalArg.min, max: totalArg.max }),
        fc.integer({ min: curArg.min, max: curArg.max }),
        fc.integer({ min: posArg.min, max: posArg.max }),
        (total, cur, pos) => expectAgreement(total, cur, pos),
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
