import { describe, expect, test } from "bun:test";
import { assertNotProduction } from "./guard";

describe("assertNotProduction", () => {
  test("throws for a production Vercel build", () => {
    expect(() => assertNotProduction({ VERCEL_ENV: "production" })).toThrow();
  });

  test("allows preview, development and an unset environment", () => {
    expect(() => assertNotProduction({ VERCEL_ENV: "preview" })).not.toThrow();
    expect(() => assertNotProduction({ VERCEL_ENV: "development" })).not.toThrow();
    expect(() => assertNotProduction({})).not.toThrow();
  });

  test("importing the fixture fails under VERCEL_ENV=production", () => {
    const run = (env: string) =>
      Bun.spawnSync(["bun", "-e", 'await import("./fixtures/projects.ts")'], {
        cwd: `${import.meta.dir}/..`,
        env: { ...process.env, VERCEL_ENV: env },
      });
    expect(run("production").exitCode).not.toBe(0);
    expect(run("preview").exitCode).toBe(0);
  });
});
