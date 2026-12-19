import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import oracleConfig from "../../../testy-laws/oracle.toml";
import { isEligible, type PersonaFactState } from "./eligibility";

type Arg = { name: string; min: number; max: number };
type Law = { name: string; fn: string; args: Arg[]; examples: number[][] };

const ORACLE_URL = process.env.ORACLE_URL;
const NUM_RUNS = 300;
const NAME = "req_persona_1__eligibility";

const law = (oracleConfig as { law: Law[] }).law.find((l) => l.name === NAME);
if (law === undefined) throw new Error(`oracle.toml has no ${NAME} law`);
if (law.args.length !== 9) throw new Error(`${NAME} must declare nine arguments`);

const instant = (n: number): Date | null => (n === 0 ? null : new Date(n * 1000));

function actual(v: number[]): boolean {
  const [now, approved, aud, from, to, expires, revoked, gen, cur] = v as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const state: PersonaFactState = {
    audience: aud === 1 ? "public" : "private",
    approvedAt: instant(approved),
    effectiveFrom: instant(from),
    effectiveTo: instant(to),
    expiresAt: instant(expires),
    revokedAt: instant(revoked),
    generation: cur,
  };
  return isEligible(state, new Date(now * 1000), gen);
}

async function expectAgreement(v: number[]): Promise<void> {
  const url = `${ORACLE_URL}/call/${law?.fn}/${v.join("/")}`;
  const response = await fetch(url);
  const answer = (await response.text()).trim();
  if (!response.ok) throw new Error(`oracle ${url} answered ${response.status}: ${answer}`);
  if (answer !== "USABLE" && answer !== "REFUSED") {
    throw new Error(`law ${NAME}: oracle answered ${answer} for ${v}`);
  }
  if (actual(v) !== (answer === "USABLE")) {
    throw new Error(`law ${NAME}: isEligible(${v}) = ${actual(v)}, oracle = ${answer}`);
  }
}

const title = ORACLE_URL
  ? `${NAME} conformance against ${ORACLE_URL}`
  : `${NAME} conformance (SKIPPED: ORACLE_URL is not set, start testos oracle serve)`;

describe(title, () => {
  const run = ORACLE_URL ? test : test.skip;
  run("agrees with the oracle on every declared example", async () => {
    for (const example of law.examples) await expectAgreement(example);
    expect(law.examples.length).toBeGreaterThan(0);
  });
  run("agrees with the oracle on drawn states within the declared ranges", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.tuple(...law.args.map((a) => fc.integer({ min: a.min, max: a.max }))),
        (v) => expectAgreement(v),
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
