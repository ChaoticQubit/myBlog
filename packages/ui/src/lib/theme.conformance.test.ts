import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import oracleConfig from "../../../../testy-laws/oracle.toml";
import { resolveTheme, type Theme } from "./theme";

type Arg = { name: string; min: number; max: number };
type Law = { name: string; fn: string; args: Arg[]; examples: number[][] };

const ORACLE_URL = process.env.ORACLE_URL;
const NUM_RUNS = 300;

const law = (oracleConfig as { law: Law[] }).law.find(
  (l) => l.name === "req_theme_1__dark_fallback",
);
if (law === undefined) throw new Error("oracle.toml has no req_theme_1__dark_fallback law");
const [codeArg] = law.args;
if (codeArg === undefined) throw new Error("req_theme_1__dark_fallback must declare code");

function rawFromCode(code: number): unknown {
  if (code === 0) return undefined;
  if (code === 1) return "dark";
  if (code === 2) return "light";
  return `garbage-${code}`;
}

async function oracleAnswer(code: number): Promise<string> {
  const url = `${ORACLE_URL}/call/${law?.fn}/${code}`;
  const response = await fetch(url);
  const body = (await response.text()).trim();
  if (!response.ok) throw new Error(`oracle ${url} answered ${response.status}: ${body}`);
  return body;
}

async function expectAgreement(code: number): Promise<void> {
  const answer = await oracleAnswer(code);
  if (answer !== "DARK" && answer !== "LIGHT") {
    throw new Error(`law ${law?.name}: oracle answered ${answer} for code ${code}`);
  }
  const expected: Theme = answer === "LIGHT" ? "light" : "dark";
  const actual = resolveTheme(rawFromCode(code));
  if (actual !== expected) {
    throw new Error(
      `law ${law?.name}: resolveTheme(${JSON.stringify(rawFromCode(code))}) = ${actual}, oracle = ${answer} for code ${code}`,
    );
  }
}

const title = ORACLE_URL
  ? `req_theme_1__dark_fallback conformance against ${ORACLE_URL}`
  : "req_theme_1__dark_fallback conformance (SKIPPED: ORACLE_URL is not set, start testos oracle serve)";

describe(title, () => {
  const run = ORACLE_URL ? test : test.skip;

  run("agrees with the oracle on every declared example", async () => {
    for (const [code] of law.examples) {
      await expectAgreement(code as number);
    }
    expect(law.examples.length).toBeGreaterThan(0);
  });

  run("agrees with the oracle on drawn codes within the declared range", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: codeArg.min, max: codeArg.max }), (code) =>
        expectAgreement(code),
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
