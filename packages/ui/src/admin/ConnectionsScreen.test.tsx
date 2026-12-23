import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ConnectionsPanel, type ConnectionsView, type KeyState, tagFor } from "./ConnectionsScreen";
import { hostedLine, NO_HOSTED } from "./SupabaseSetup";

const none: KeyState = { saved: false, test: null };
const view = (vercel: KeyState = none): ConnectionsView => ({
  database: "up",
  problem: null,
  github: { login: "sample-person", lastSync: "1 hour ago" },
  keys: { vercel, github: none, anthropic: vercel },
  supabase: { saved: false, lastBackup: null, hosted: NO_HOSTED },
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
    expect(card("Vercel", view())).not.toContain("Set up site");
    const works = view({ saved: true, test: { result: "works", ago: "just now" } });
    expect(card("Vercel", works)).toContain("Choose your project");
    const chosen = { project: "sample-site", build: "Ready in 9 s, 2 hours ago" };
    const built = card("Vercel", { ...works, vercel: chosen });
    expect(built).toContain("Project: sample-site.");
    expect(built).toContain("Ready in 9 s, 2 hours ago");
    expect(built).toContain("Set up site");
  });
});

describe("what is not a key", () => {
  test("shows the real GitHub name and sync, and the local database", () => {
    const github = card("GitHub", view());
    expect(github).toContain("sample-person");
    expect(github).toContain("1 hour ago");
    const database = card("Supabase", view());
    expect(database).toContain("Not added");
    expect(database).toContain(">Not connected<");
    expect(database).toContain(">Add key<");
    const online = { ...NO_HOSTED, use: "hosted" as const, setUp: true };
    const supabase = { saved: true, lastBackup: null, hosted: online };
    expect(card("Supabase", { ...view(), supabase })).toContain(">Connected<");
    expect(card("Supabase", { ...view(), supabase, database: "down" })).toContain("Not answering");
  });

  test("says a saved address is kept and never shows it", () => {
    const saved = card("Supabase", {
      ...view(),
      supabase: { saved: true, lastBackup: "2 hours ago", hosted: NO_HOSTED },
    });
    expect(saved).toContain("Database address");
    expect(saved).toContain(">Saved<");
    expect(saved).toContain("2 hours ago");
    expect(saved).toContain(">Replace key<");
    expect(saved).toContain(">Set up<");
    expect(saved).toContain(">Test<");
    expect(saved).toContain(">Not in use<");
  });

  test("says where the content is, and what the last job ran into", () => {
    expect(hostedLine(true, { ...NO_HOSTED, use: "hosted" }).words).toBe("Your content is online.");
    const job = { verb: "copy" as const, state: "failed" as const, words: "No.", steps: [] };
    expect(hostedLine(true, { ...NO_HOSTED, job })).toEqual({ words: "No.", bad: true });
    const running = {
      ...job,
      state: "running" as const,
      steps: [{ title: "Write it online", state: "running" as const }],
    };
    expect(hostedLine(true, { ...NO_HOSTED, job: running }).words).toBe("Write it online...");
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
