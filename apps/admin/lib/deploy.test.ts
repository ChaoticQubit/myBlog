import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import {
  afterPublicSave,
  createDeployer,
  type DeployOutcome,
  parseDebounceMs,
  validateHookUrl,
} from "./deploy.ts";
import type { Resolved } from "./target.ts";

const prod: Resolved = { target: "prod", url: "postgres://x@prod.invalid/p" };
const local: Resolved = { target: "local", url: "postgres://x@127.0.0.1/p" };

let server: Server;
let calls: string[];
let status: number;
let origin: string;

beforeEach(async () => {
  calls = [];
  status = 201;
  server = createServer((req, res) => {
    calls.push(`${req.method} ${req.url}`);
    res.statusCode = status;
    res.end("{}");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
  server.close();
});

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

function deployer(extra: Record<string, string> = {}) {
  const recorded: DeployOutcome[] = [];
  const instance = createDeployer({
    env: {
      VERCEL_DEPLOY_HOOK_URL: `${origin}/hook`,
      ADMIN_DEPLOY_ALLOW_LOOPBACK: "1",
      ...extra,
    },
    debounceMs: 40,
    record: async (_resolved, outcome) => {
      recorded.push(outcome);
    },
  });
  return { instance, recorded };
}

describe("validateHookUrl", () => {
  test("accepts only the Vercel API prefix", () => {
    expect(validateHookUrl("https://api.vercel.com/v1/integrations/deploy/abc", {})).toContain(
      "api.vercel.com",
    );
    for (const bad of [
      "http://api.vercel.com/x",
      "https://api.vercel.com.evil.example/x",
      "https://evil.example/https://api.vercel.com/",
      "https://user@api.vercel.com/x",
      "",
      "not a url",
    ]) {
      expect(() => validateHookUrl(bad, {})).toThrow();
    }
  });

  test("loopback needs the explicit test flag", () => {
    expect(() => validateHookUrl("http://127.0.0.1:9/h", {})).toThrow();
    expect(validateHookUrl("http://127.0.0.1:9/h", { ADMIN_DEPLOY_ALLOW_LOOPBACK: "1" })).toBe(
      "http://127.0.0.1:9/h",
    );
    expect(() =>
      validateHookUrl("http://evil.example/h", { ADMIN_DEPLOY_ALLOW_LOOPBACK: "1" }),
    ).toThrow();
  });
});

describe("the deployer", () => {
  test("a burst of prod saves makes exactly one call", async () => {
    const { instance, recorded } = deployer();
    expect(instance.notify(prod)).toBe("scheduled");
    expect(instance.notify(prod)).toBe("coalesced");
    expect(instance.notify(prod)).toBe("coalesced");
    await wait(200);
    expect(calls).toEqual(["POST /hook"]);
    expect(recorded).toEqual([{ ok: true, status: 201 }]);
  });

  test("a later burst makes a second call", async () => {
    const { instance } = deployer();
    instance.notify(prod);
    await wait(150);
    instance.notify(prod);
    await wait(150);
    expect(calls.length).toBe(2);
  });

  test("a local save never deploys", async () => {
    const { instance, recorded } = deployer();
    expect(instance.notify(local)).toBe("local");
    await wait(150);
    expect(calls).toEqual([]);
    expect(recorded).toEqual([]);
  });

  test("a failing hook is recorded as a failure and never throws", async () => {
    status = 500;
    const { instance, recorded } = deployer();
    instance.notify(prod);
    await wait(200);
    expect(recorded).toEqual([{ ok: false, status: 500, reason: "the hook answered 500" }]);
  });

  test("an unset or invalid hook is recorded and nothing is sent", async () => {
    const unset = deployer({ VERCEL_DEPLOY_HOOK_URL: "" });
    unset.instance.notify(prod);
    const bad = deployer({ VERCEL_DEPLOY_HOOK_URL: "https://evil.example/h" });
    bad.instance.notify(prod);
    await wait(200);
    expect(calls).toEqual([]);
    expect(unset.recorded[0]?.ok).toBe(false);
    expect(bad.recorded[0]?.ok).toBe(false);
    expect(JSON.stringify([unset.recorded, bad.recorded])).not.toContain("evil.example");
  });

  test("an unreachable hook is recorded without the address", async () => {
    server.close();
    const { instance, recorded } = deployer();
    instance.notify(prod);
    await wait(300);
    expect(recorded[0]?.ok).toBe(false);
    expect(JSON.stringify(recorded)).not.toContain("127.0.0.1");
  });

  test("a prod notice with no target is refused by the invariant", () => {
    const { instance } = deployer();
    expect(() => instance.notify({ target: "staging", url: "" } as unknown as Resolved)).toThrow();
  });
});

describe("validateHookUrl return value", () => {
  test("returns the normalised href, not the raw text", () => {
    expect(validateHookUrl("https://API.vercel.com/x y", {})).toBe("https://api.vercel.com/x%20y");
  });
});

describe("the debounce setting", () => {
  test("unset or empty gives the default and a whole number in range is used", () => {
    expect(parseDebounceMs({})).toBe(3000);
    expect(parseDebounceMs({ ADMIN_DEPLOY_DEBOUNCE_MS: "" })).toBe(3000);
    expect(parseDebounceMs({ ADMIN_DEPLOY_DEBOUNCE_MS: "0" })).toBe(0);
    expect(parseDebounceMs({ ADMIN_DEPLOY_DEBOUNCE_MS: "60000" })).toBe(60000);
  });

  test("a malformed value is refused with a message naming the variable", () => {
    for (const bad of ["abc", "-1", "1.5", "60001", "1e3", " 5", "NaN"]) {
      expect(() => parseDebounceMs({ ADMIN_DEPLOY_DEBOUNCE_MS: bad })).toThrow(
        "ADMIN_DEPLOY_DEBOUNCE_MS",
      );
    }
  });

  test("loading the module with a malformed value refuses at startup", () => {
    const run = Bun.spawnSync(["bun", "-e", 'await import("./lib/deploy.ts")'], {
      cwd: join(import.meta.dir, ".."),
      env: { ...process.env, ADMIN_DEPLOY_DEBOUNCE_MS: "soon" },
      stderr: "pipe",
    });
    expect(run.exitCode).not.toBe(0);
    expect(run.stderr.toString()).toContain("ADMIN_DEPLOY_DEBOUNCE_MS");
  });
});

describe("afterPublicSave", () => {
  test("never throws and records a failed outcome when scheduling breaks", async () => {
    const recorded: DeployOutcome[] = [];
    const record = async (_resolved: Resolved, outcome: DeployOutcome) => {
      recorded.push(outcome);
    };
    const broken = {
      notify: () => {
        throw new Error("boom with secret-value");
      },
    };
    expect(afterPublicSave(prod, { deployer: broken, record })).toBe("failed");
    await wait(20);
    expect(recorded).toEqual([{ ok: false, reason: "the deploy could not be scheduled" }]);
  });

  test("a failing recorder is swallowed too", async () => {
    const broken = {
      notify: () => {
        throw new Error("boom");
      },
    };
    const record = async () => {
      throw new Error("db down");
    };
    expect(afterPublicSave(prod, { deployer: broken, record })).toBe("failed");
    await wait(20);
  });
});
