import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Database } from "../../lib/database.ts";
import { ProjectsContent } from "../(dashboard)/projects/content.tsx";

describe("the projects page without its database", () => {
  test("says what to do, keeps the reason for the log and never shows it", async () => {
    const reason = new Error('password authentication failed for "owner_admin" at 10.9.8.7');
    const down: Database = () => Promise.reject(reason);
    const logged: unknown[][] = [];

    const html = renderToStaticMarkup(
      await ProjectsContent({ database: down, log: (...line) => logged.push(line) }),
    );

    expect(html).toContain("<h1>Projects</h1>");
    expect(html).toContain('role="alert"');
    expect(html).toContain("Run scripts/preview.sh to start it, then reload this page.");
    expect(html).not.toContain("10.9.8.7");
    expect(html).not.toContain("password");
    expect(logged).toEqual([["the projects screen could not be read", reason]]);
  });
});
