import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ConnectionsPanel, type ConnectionsView, type KeyState, tagFor } from "./ConnectionsScreen";

const none: KeyState = { saved: false, test: null };
const view = (vercel: KeyState = none): ConnectionsView => ({
  database: "up",
  problem: null,
  github: { login: "sample-person", lastSync: "1 hour ago" },
  keys: { vercel, github: none, anthropic: vercel },
  vercel: { project: null, build: null },
});
const card = (name: string, of: ConnectionsView) => {
  const html = renderToStaticMarkup(<ConnectionsPanel view={of} />);
  const found = html.split("<section").find((part) => part.includes(`>${name}</h2>`));
  return found ?? "";
};

describe("a key card", () => {
  test("says Connected only after a test that worked", () => {
    const saved = (test: KeyState["test"]) => tagFor({ saved: true, test }).words;
    expect(tagFor(none).words).toBe("Not connected");
    expect(saved(null)).toBe("Saved, not tested");
    expect(saved({ result: "works", ago: "just now" })).toBe("Connected");
    expect(saved({ result: "refused", ago: "just now" })).toBe("Key refused");
    expect(saved({ result: "unreachable", ago: "just now" })).toBe("Not confirmed");
    expect(saved({ result: "unexpected", ago: "just now" })).toBe("Not confirmed");
  });

  test("trips on a result for a key that is not saved", () => {
    expect(() => tagFor({ saved: false, test: { result: "works", ago: "" } })).toThrow(
      "a key that is not saved has no test result",
    );
  });

  test("offers to add, then to replace and test, and never holds a field until asked", () => {
    expect(card("Vercel", view())).toContain("Add key");
    expect(card("Vercel", view())).not.toContain(">Test<");
    const saved = card("Vercel", view({ saved: true, test: null }));
    expect(saved).toContain("Replace key");
    expect(saved).toContain(">Test<");
    expect(renderToStaticMarkup(<ConnectionsPanel view={view()} />)).not.toContain("<input");
  });

  test("keeps the last result and its time, and says what is wrong", () => {
    const refused = card(
      "Anthropic",
      view({ saved: true, test: { result: "refused", ago: "2 days ago" } }),
    );
    expect(refused).toContain("Refused, 2 days ago");
    expect(refused).toContain("The key was refused. Replace it.");
  });

  test("shows Vercel's last build and offers its project only with a token", () => {
    expect(card("Vercel", view())).toContain("Never");
    expect(card("Vercel", view())).not.toContain("Project and keys");
    const works = view({ saved: true, test: { result: "works", ago: "just now" } });
    expect(card("Vercel", works)).toContain("Choose your project");
    const chosen = { project: "sample-site", build: "Ready in 9 s, 2 hours ago" };
    const built = card("Vercel", { ...works, vercel: chosen });
    expect(built).toContain("Project: sample-site.");
    expect(built).toContain("Ready in 9 s, 2 hours ago");
    expect(built).toContain("Project and keys");
  });
});

describe("what is not a key", () => {
  test("shows the real GitHub name and sync, and the local database", () => {
    const github = card("GitHub", view());
    expect(github).toContain("sample-person");
    expect(github).toContain("1 hour ago");
    const database = card("Supabase", view());
    expect(database).toContain("On this computer");
    expect(database).toContain(">Connected<");
    expect(database).not.toContain("<button");
    expect(card("Supabase", { ...view(), database: "down" })).toContain("Not answering");
  });

  test("shows the file problem and offers no key button", () => {
    const html = renderToStaticMarkup(
      <ConnectionsPanel view={{ ...view(), keys: null, problem: "Run: chmod 600" }} />,
    );
    expect(html).toContain("Run: chmod 600");
    expect(html).toContain("Not known");
    expect(html).not.toContain("<button");
  });
});
