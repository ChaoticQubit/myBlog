import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ShelfPage from "../(dashboard)/shelf/page.tsx";

const SECRET = "sample-secret-in-the-address";
const kept = process.env.DATABASE_URL_OWNER_ADMIN;
const logged = spyOn(console, "error").mockImplementation(() => {});

beforeAll(() => {
  process.env.DATABASE_URL_OWNER_ADMIN = `postgres://owner_admin:${SECRET}@127.0.0.1:1/postgres`;
});

afterAll(() => {
  if (kept === undefined) delete process.env.DATABASE_URL_OWNER_ADMIN;
  else process.env.DATABASE_URL_OWNER_ADMIN = kept;
  logged.mockRestore();
});

describe("the shelf page", () => {
  test("says what to do when the database is down, and never the error", async () => {
    const page = (await ShelfPage()) as ReactElement<{ children: ReactNode }>;
    const html = renderToStaticMarkup(page.props.children);
    expect(html).toContain(
      "The shelf could not be read. Start the database with scripts/preview.sh, then reload this page.",
    );
    expect(html).toContain('role="alert"');
    for (const leak of [SECRET, "127.0.0.1", "ECONNREFUSED", "not reachable"]) {
      expect(html).not.toContain(leak);
    }
    expect(JSON.stringify(logged.mock.calls)).not.toContain(SECRET);
  });
});
