import { test as base, expect } from "@playwright/test";

/**
 * A test that fails when a page it opened broke its content security policy, logged an
 * error or threw. A test that means to trigger one empties `problems` before it ends.
 */
export const test = base.extend<{ problems: string[] }>({
  problems: [
    async ({ context }, use) => {
      const problems: string[] = [];
      await context.exposeBinding("reportViolation", (_source, line: string) => {
        problems.push(line);
      });
      await context.addInitScript(() => {
        document.addEventListener("securitypolicyviolation", (event) => {
          const report = (window as unknown as { reportViolation: (line: string) => void })
            .reportViolation;
          report(`violation ${event.violatedDirective} ${event.blockedURI} ${location.pathname}`);
        });
      });
      context.on("console", (message) => {
        if (message.type() !== "error") return;
        problems.push(`console ${message.text()} ${message.location().url}`);
      });
      context.on("weberror", (error) => problems.push(`thrown ${error.error().message}`));
      await use(problems);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
