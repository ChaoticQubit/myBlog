import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { databaseDeps, type SearchDeps, searchResponse } from "../apps/web/lib/search-api";
import { connect } from "../packages/db/src/client";
import { EMBED_DIMENSIONS } from "../packages/search/src/embed";
import { embedPassages } from "../packages/site/src/passage-store";
import {
  article,
  type LiveDatabase,
  liveDatabase,
  project,
  says,
  shelf,
  unfinished,
} from "./live-seed";

const needed = [
  "DATABASE_URL_LOCAL",
  "WEB_READER_PASSWORD",
  "INDEXER_PASSWORD",
  "OWNER_ADMIN_PASSWORD",
];
const missing = needed.filter((name) => (process.env[name] ?? "") === "");
if (missing.length > 0 && process.env.REQUIRE_DB === "1") {
  throw new Error(`search-api.db.test.ts: ${missing.join(", ")} not set`);
}

type Body = {
  mode: string;
  results: { kind: string; title: string; url: string; snippet: string; date: string | null }[];
  next: string | null;
};

describe.skipIf(missing.length > 0)("/api/search over the live release", () => {
  let live: LiveDatabase;
  let deps: SearchDeps;
  let quiet: ReturnType<typeof spyOn>;

  const get = (q: string, over: Partial<SearchDeps> = {}) =>
    searchResponse(new URL(`http://x.test/api/search?q=${encodeURIComponent(q)}`), {
      ...deps,
      ...over,
    });
  const ask = async (q: string, over: Partial<SearchDeps> = {}): Promise<Body> => {
    const res = await get(q, over);
    expect(res.status).toBe(200);
    return (await res.json()) as Body;
  };
  const urls = async (q: string) => (await ask(q)).results.map((r) => r.url);
  const refused = async (q: string) => {
    const res = await get(q);
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toBe('{"error":"unavailable"}');
  };

  const ids: Record<string, string> = {};

  beforeAll(async () => {
    quiet = spyOn(console, "error").mockImplementation(() => {});
    live = await liveDatabase("searchlive");
    deps = { embed: async () => null, query: databaseDeps(live.env).query };
  }, 60_000);

  afterAll(async () => {
    quiet?.mockRestore();
    await live?.drop();
  });

  test("before the first release it is unavailable, and says nothing else", async () => {
    await live.insert("articles", article("first", "kumquat"));
    await refused("kumquat");
  });

  test("nothing that is not live is found, whatever keeps it from being live", async () => {
    await live.features({});
    ids.draft = await live.insert("articles", article("drafted", "bromeliad", "draft"));
    ids.withdrawn = await live.insert("articles", article("pulled", "tamarind"));
    ids.edited = await live.insert("articles", article("edited", "quokka"));
    ids.hiddenIdea = await live.insert(
      "notes_unfinished",
      unfinished("hidden-idea", "narwhal", false),
    );
    ids.droppedIdea = await live.insert(
      "notes_unfinished",
      unfinished("dropped-idea", "axolotl", true),
    );
    ids.hidden = await live.insert("projects", project("veiled", "pangolin", { hidden: true }));
    ids.gone = await live.insert(
      "projects",
      project("retired", "okapi", { withdrawn_at: "2026-01-01T00:00:00Z" }),
    );
    const repository = await live.insert("repositories", {
      github_id: 7,
      owner: "octo",
      name: "secret",
      full_name: "octo/secret",
      html_url: "https://github.com/octo/secret",
      observed_visibility: "private",
    });
    ids.secretRepo = await live.insert(
      "projects",
      project("sealed", "dugong", { repository_id: Number(repository) }),
    );
    ids.repository = repository;
    ids.private = await live.insert("media_entries", shelf("Sample book", "lemur", true));
    ids.page = await live.insert("projects", project("plain", "sample"));
    await live.admin`insert into pages (slug, title, body)
      values ('colophon', 'Colophon', ${says("Set in marmot.")})`;
    await live.publish();

    await live.update("articles", ids.withdrawn, { state: "withdrawn" });
    await live.update("articles", ids.edited, { body: says("This essay is about wombat.") });
    await live.update("notes_unfinished", ids.droppedIdea, { published: false });
    await live.publish();

    await live.insert("articles", article("unreleased", "ocelot"));

    for (const word of [
      "bromeliad",
      "tamarind",
      "quokka",
      "narwhal",
      "axolotl",
      "pangolin",
      "okapi",
      "dugong",
      "lemur",
      "marmot",
      "ocelot",
    ]) {
      expect([word, await ask(word)]).toEqual([word, { mode: "keyword", results: [], next: null }]);
    }
    expect(await urls("wombat")).toEqual(["/writing/edited"]);
    expect(await urls("kumquat")).toEqual(["/writing/first"]);
  }, 30_000);

  test("each of them shows once a release makes it live", async () => {
    await live.update("articles", ids.draft as string, { state: "ready" });
    await live.update("articles", ids.withdrawn as string, { state: "ready" });
    await live.update("notes_unfinished", ids.hiddenIdea as string, { published: true });
    await live.update("notes_unfinished", ids.droppedIdea as string, { published: true });
    await live.update("projects", ids.hidden as string, { hidden: false });
    await live.admin`update projects set withdrawn_at = null where slug = 'retired'`;
    await live.update("repositories", ids.repository as string, { observed_visibility: "public" });
    await live.update("media_entries", ids.private as string, { private: false });
    await live.insert("resume_entries", {
      kind: "role",
      title: "Keeper",
      description: "Looked after an ocelot and a caracal.",
    });
    await live.publish();

    expect(await urls("bromeliad")).toEqual(["/writing/drafted"]);
    expect(await urls("tamarind")).toEqual(["/writing/pulled"]);
    expect(await urls("narwhal")).toEqual(["/unfinished#unfinished-hidden-idea"]);
    expect(await urls("axolotl")).toEqual(["/unfinished#unfinished-dropped-idea"]);
    expect(await urls("pangolin")).toEqual(["/projects/veiled"]);
    expect(await urls("okapi")).toEqual(["/projects/retired"]);
    expect(await urls("dugong")).toEqual(["/projects/sealed"]);
    expect((await urls("ocelot")).sort()).toEqual(["/resume#resume-role", "/writing/unreleased"]);
    expect((await ask("lemur")).results).toEqual([
      expect.objectContaining({ kind: "shelf", title: "Sample book", url: "/shelf" }),
    ]);
  }, 30_000);

  test("a page is found only when the site has a route for it", async () => {
    await live.admin`insert into pages (slug, title, body)
      values ('privacy', 'Privacy', ${says("No cookies for any capybara.")})`;
    await live.publish();
    expect((await ask("capybara")).results).toEqual([
      expect.objectContaining({ kind: "page", url: "/privacy" }),
    ]);
    expect(await urls("marmot")).toEqual([]);
  });

  test("a switch turned off and made live is obeyed at once, and back on", async () => {
    await live.features({ search: false });
    expect(await urls("kumquat")).toEqual(["/writing/first"]);
    await live.publish();
    await refused("kumquat");
    await live.features({});
    await live.publish();
    expect(await urls("kumquat")).toEqual(["/writing/first"]);
  });

  test("a feature that is off takes its kind out of the results", async () => {
    await live.features({ writing: false, rss: false });
    await live.publish();
    expect(await urls("kumquat")).toEqual([]);
    expect(await urls("pangolin")).toEqual(["/projects/veiled"]);
    await live.features({});
    await live.publish();
  });

  test("going back to a release brings its text back and drops the newer one", async () => {
    await live.update("articles", ids.edited as string, { body: says("All about serval.") });
    const old = await live.publish();
    await live.update("articles", ids.edited as string, { body: says("All about margay.") });
    await live.publish();
    expect(await urls("serval")).toEqual([]);
    await live.rollback(old);
    expect(await urls("serval")).toEqual(["/writing/edited"]);
    expect(await urls("margay")).toEqual([]);
  });

  test("text search works with no vectors, with some, and with a vector of the query", async () => {
    const vector = new Array<number>(EMBED_DIMENSIONS).fill(0.5);
    const embed = async () => vector;
    const none = await ask("kumquat", { embed });
    expect(none.mode).toBe("hybrid");
    expect(none.results.map((r) => r.url)).toEqual(["/writing/first"]);
    expect((await ask("zzzzqqqq", { embed })).results).toEqual([]);

    await embedPassages(live.owner.sql, {
      url: "",
      secret: "",
      embed: async (texts) => texts.map(() => vector),
    });
    expect((await ask("zzzzqqqq", { embed })).results).not.toEqual([]);
    await live.update("articles", ids.edited as string, { body: says("Now about kinkajou.") });
    await live.publish();
    const mixed = await ask("kinkajou", { embed });
    expect(mixed.results.map((r) => r.url)).toContain("/writing/edited");
  });

  test("a database that cannot be reached is the bare answer", async () => {
    const down = { DATABASE_URL_WEB_READER: "postgres://web_reader:x@127.0.0.1:1/postgres" };
    const res = await get("kumquat", { query: databaseDeps(down).query });
    expect(res.status).toBe(503);
    expect(await res.text()).toBe('{"error":"unavailable"}');
  });

  test("the route's role reads no stored passage for itself", async () => {
    const { sql } = connect("web_reader", live.env);
    await expect(sql`select 1 from snapshot_passages`.execute()).rejects.toThrow(
      "permission denied",
    );
  });
});
