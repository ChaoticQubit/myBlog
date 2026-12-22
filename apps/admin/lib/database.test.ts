import { describe, expect, test } from "bun:test";
import type { Connection } from "@myblog/db/client";
import { connectionString, createDatabase } from "./database.ts";

const at = (name: string) => `postgres://owner_admin:s3cretpass@127.0.0.1:1/${name}`;
const code = (connection: Connection) =>
  connection.sql`select 1`.then(
    () => "answered",
    (error: { code?: string }) => error.code,
  );

describe("database", () => {
  test("reads the owner_admin string from the environment", () => {
    expect(connectionString({ DATABASE_URL_OWNER_ADMIN: at("a") })).toBe(at("a"));
    expect(connectionString({})).toBe("");
  });

  test("opens one pool and reuses it, and a changed string closes the old one", async () => {
    let url = at("first");
    const database = createDatabase(() => url);
    const first = await database(async (c) => c);
    expect(await database(async (c) => c)).toBe(first);
    expect(await code(first)).toBe("ECONNREFUSED");
    url = at("second");
    const second = await database(async (c) => c);
    expect(second).not.toBe(first);
    expect(await code(first)).toBe("CONNECTION_ENDED");
    expect(await code(second)).toBe("ECONNREFUSED");
  });

  test("the old pool stays open while a use of it is still running", async () => {
    let url = at("third");
    const database = createDatabase(() => url);
    const gate = Promise.withResolvers<void>();
    let during: string | undefined;
    const running = database(async (c) => {
      await gate.promise;
      during = await code(c);
      return c;
    });
    url = at("fourth");
    await database(async () => {});
    gate.resolve();
    const old = await running;
    expect(during).toBe("ECONNREFUSED");
    expect(await code(old)).toBe("CONNECTION_ENDED");
  });

  test("an unset string trips an assertion", async () => {
    await expect(createDatabase(() => "")(async () => "used")).rejects.toThrow(
      "the admin connection string is not set",
    );
  });

  test("a string for another host or none is refused without repeating it", async () => {
    for (const url of [
      "",
      "postgres://owner_admin:s3cretpass@db.example.invalid/x",
      "s3cretpass",
    ]) {
      const failure = await createDatabase(() => url)(async () => "used").then(
        () => "",
        (error: Error) => `${error.message}\n${error.stack}`,
      );
      expect(failure).not.toBe("");
      expect(failure).not.toContain("s3cretpass@");
      expect(failure).not.toContain("db.example.invalid");
    }
  });
});
