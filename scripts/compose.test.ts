import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

type Service = { profiles?: string[]; ports?: string[]; image?: string };
const compose = parse(readFileSync(join(import.meta.dir, "..", "docker-compose.yml"), "utf8")) as {
  services: Record<string, Service>;
};

describe("docker-compose.yml", () => {
  test("the admin service is in the admin profile and publishes only 127.0.0.1:4100:4100", () => {
    const admin = compose.services.admin;
    expect(admin?.profiles).toEqual(["admin"]);
    expect(admin?.ports).toEqual(["127.0.0.1:4100:4100"]);
  });
  test("every published port in the file is bound to 127.0.0.1", () => {
    for (const [name, service] of Object.entries(compose.services)) {
      for (const port of service.ports ?? []) {
        expect(port.startsWith("127.0.0.1:"), `${name}: ${port}`).toBe(true);
      }
    }
  });
});
