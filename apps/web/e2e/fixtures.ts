import {
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  test as base,
  expect,
  type Page,
} from "@playwright/test";

const CSP_PATTERN = /content security policy|refused to (?:execute|load|apply|connect|frame)/i;

declare global {
  interface Window {
    __cspViolations?: string[];
  }
}

const RECORD_VIOLATIONS = `
  window.__cspViolations = [];
  document.addEventListener("securitypolicyviolation", (event) => {
    window.__cspViolations.push(event.violatedDirective + " " + event.blockedURI);
  });
`;

type Watch = { problems: () => Promise<string[]>; stop: () => void };

async function violationsOf(page: Page): Promise<string[]> {
  if (page.isClosed()) return [];
  return page.evaluate(() => window.__cspViolations ?? []).catch(() => []);
}

/**
 * Starts recording CSP violations, CSP console errors and uncaught page
 * errors on every page of the context.
 */
async function watch(context: BrowserContext): Promise<Watch> {
  const seen: string[] = [];
  let stopped = false;
  await context.addInitScript(RECORD_VIOLATIONS);
  context.on("console", (message) => {
    if (!stopped && message.type() === "error" && CSP_PATTERN.test(message.text())) {
      seen.push(`console: ${message.text()}`);
    }
  });
  context.on("weberror", (error) => !stopped && seen.push(`pageerror: ${error.error().message}`));
  return {
    stop: () => {
      stopped = true;
    },
    problems: async () => {
      if (stopped) return [];
      const found = [...seen];
      for (const page of context.pages()) {
        for (const violation of await violationsOf(page)) found.push(`csp: ${violation}`);
      }
      return found;
    },
  };
}

type Guard = { assertCleanThenStop: () => Promise<void> };

type Fixtures = {
  guard: Guard;
  freshContext: (options?: BrowserContextOptions) => Promise<BrowserContext>;
};

export const test = base.extend<Fixtures>({
  guard: [
    async ({ context }, use) => {
      const watcher = await watch(context);
      await use({
        assertCleanThenStop: async () => {
          expect(await watcher.problems(), "CSP violations or page errors").toEqual([]);
          watcher.stop();
        },
      });
      expect(await watcher.problems(), "CSP violations or page errors").toEqual([]);
    },
    { auto: true },
  ],
  freshContext: async ({ browser, viewport }, use) => {
    const opened: { context: BrowserContext; watcher: Watch }[] = [];
    await use(async (options = {}) => open(browser, { viewport, ...options }, opened));
    for (const { context, watcher } of opened) {
      expect(await watcher.problems(), "CSP violations or page errors").toEqual([]);
      await context.close();
    }
  },
});

async function open(
  browser: Browser,
  options: BrowserContextOptions,
  opened: { context: BrowserContext; watcher: Watch }[],
): Promise<BrowserContext> {
  const context = await browser.newContext(options);
  opened.push({ context, watcher: await watch(context) });
  return context;
}

export { expect };
