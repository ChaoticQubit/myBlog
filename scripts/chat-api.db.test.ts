import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { type ChatApiDeps, chatResponse, databaseChat } from "../apps/web/lib/chat-api";
import { databaseDeps, searchResponse } from "../apps/web/lib/search-api";
import type { ChatInput, ChatProvider } from "../packages/persona/src/prompt";
import { buildPrompt } from "../packages/persona/src/prompt";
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
  throw new Error(`chat-api.db.test.ts: ${missing.join(", ")} not set`);
}

type Reply = {
  status: number;
  body: { kind?: string; text?: string; citations?: { label: string; url: string }[] };
  seen: string;
  cited: string[];
};

const PAST = "2020-01-01T00:00:00Z";
const FUTURE = "2099-01-01T00:00:00Z";
const UNAVAILABLE = { error: "unavailable" };

const fact = (label: string, word: string, over: Record<string, string | null> = {}) => ({
  label,
  body: `A fact about ${word}.`,
  audience: "public",
  approved_at: PAST,
  ...over,
});

describe.skipIf(missing.length > 0)("/api/chat over the live release", () => {
  let live: LiveDatabase;
  let quiet: ReturnType<typeof spyOn>;
  let visitor = 0;
  const ids: Record<string, string> = {};

  const ask = async (question: string, meanwhile?: () => Promise<void>): Promise<Reply> => {
    const inputs: ChatInput[] = [];
    const provider: ChatProvider = {
      answer: async (input) => {
        inputs.push(input);
        await meanwhile?.();
        return { text: "Sample answer.", citations: input.passages.map((p) => p.id) };
      },
    };
    const { aiEnabled, takeBudget, ...chat } = databaseChat(live.env);
    const deps: ChatApiDeps = {
      killed: false,
      provider,
      aiEnabled,
      takeBudget,
      chat,
      host: "x.test",
    };
    visitor += 1;
    const res = await chatResponse(
      new Request("http://x.test/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": `v${visitor}` },
        body: JSON.stringify({ question }),
      }),
      deps,
    );
    const body = (await res.json()) as Reply["body"];
    const prompts = inputs.map((input) => {
      const { system, user } = buildPrompt(input);
      const { sources } = JSON.parse(user) as { sources: unknown };
      return { system, sources };
    });
    return {
      status: res.status,
      body,
      seen: JSON.stringify({ prompts, body }),
      cited: (body.citations ?? []).map((c) => c.url),
    };
  };
  const search = async (word: string) => {
    const res = await searchResponse(new URL(`http://x.test/api/search?q=${word}`), {
      embed: async () => null,
      query: databaseDeps(live.env).query,
    });
    expect(res.status).toBe(200);
    return ((await res.json()) as { results: { url: string }[] }).results;
  };
  const unseen = async (words: readonly string[]) => {
    for (const word of words) {
      const reply = await ask(word);
      const found = JSON.stringify(await search(word));
      expect([word, reply.status, reply.seen.includes(word), found.includes(word)]).toEqual([
        word,
        200,
        false,
        false,
      ]);
    }
  };
  const refused = async (question: string) => {
    const reply = await ask(question);
    expect([reply.status, reply.body]).toEqual([503, UNAVAILABLE]);
  };
  const setAi = (on: boolean) =>
    live.admin`update settings set value = ${JSON.stringify(on)}::text::jsonb
      where key = 'ai_enabled'`;

  beforeAll(async () => {
    quiet = spyOn(console, "error").mockImplementation(() => {});
    live = await liveDatabase("chatlive");
    await live.admin`update settings set value = '1000'::jsonb
      where key like 'chat_budget_%'`;
  }, 60_000);

  afterAll(async () => {
    quiet?.mockRestore();
    await live?.drop();
  });

  test("before the first release it is unavailable, even with the AI setting on", async () => {
    await setAi(true);
    await live.insert("articles", article("first", "kumquat"));
    await refused("kumquat");
  });

  test("no evidence, prompt or answer holds anything that is not live", async () => {
    await live.features({});
    ids.draft = await live.insert("articles", article("drafted", "bromeliad", "draft"));
    ids.withdrawn = await live.insert("articles", article("pulled", "tamarind"));
    ids.idea = await live.insert("notes_unfinished", unfinished("hidden-idea", "narwhal", false));
    ids.project = await live.insert("projects", project("veiled", "pangolin", { hidden: true }));
    ids.shelf = await live.insert("media_entries", shelf("Sample book", "lemur", true));
    ids.droppedIdea = await live.insert(
      "notes_unfinished",
      unfinished("dropped-idea", "coypu", true),
    );
    ids.retired = await live.insert(
      "projects",
      project("retired", "vicuna", { withdrawn_at: PAST }),
    );
    ids.repository = await live.insert("repositories", {
      github_id: 7,
      owner: "octo",
      name: "secret",
      full_name: "octo/secret",
      html_url: "https://github.com/octo/secret",
      observed_visibility: "private",
    });
    await live.insert(
      "projects",
      project("sealed", "numbat", { repository_id: Number(ids.repository) }),
    );
    ids.private = await live.insert(
      "persona_facts",
      fact("Private", "axolotl", { audience: "private" }),
    );
    ids.unapproved = await live.insert(
      "persona_facts",
      fact("Unapproved", "okapi", { approved_at: null }),
    );
    ids.revoked = await live.insert(
      "persona_facts",
      fact("Revoked", "dugong", { revoked_at: PAST }),
    );
    await live.insert("persona_facts", fact("Expired", "marmot", { expires_at: PAST }));
    await live.insert("persona_facts", fact("Ended", "ocelot", { effective_to: PAST }));
    await live.insert("persona_facts", fact("Later", "caracal", { effective_from: FUTURE }));
    ids.fact = await live.insert("persona_facts", fact("Reading", "serval"));
    ids.voice = await live.insert("persona_versions", {
      voice: "Plain voice.",
      style_examples: "[]",
      boundaries: "",
      published: true,
      published_at: PAST,
    });
    await live.admin`insert into pages (slug, title, body)
      values ('colophon', 'Colophon', ${says("Set in margay.")})`;
    await live.publish();

    await live.update("articles", ids.withdrawn, { state: "withdrawn" });
    await live.update("notes_unfinished", ids.droppedIdea, { published: false });
    await live.publish();
    await live.insert("articles", article("unreleased", "wombat"));
    await live.update("persona_versions", ids.voice, {
      voice: "Draft voice about kinkajou.",
      boundaries: "Never mention quokka.",
      style_examples: '["An example about coati."]',
    });

    await unseen([
      "bromeliad",
      "tamarind",
      "narwhal",
      "pangolin",
      "lemur",
      "axolotl",
      "okapi",
      "dugong",
      "marmot",
      "ocelot",
      "caracal",
      "margay",
      "wombat",
      "coypu",
      "vicuna",
      "numbat",
    ]);
    const released = await ask("kumquat serval");
    expect(released.cited.sort()).toEqual(["/", "/writing/first"]);
    expect(released.seen).toContain("Plain voice.");
    for (const word of ["kinkajou", "quokka", "coati"]) expect(released.seen).not.toContain(word);
  }, 60_000);

  test("each of them reaches the model once a release makes it live", async () => {
    await live.update("articles", ids.draft as string, { state: "ready" });
    await live.update("articles", ids.withdrawn as string, { state: "ready" });
    await live.update("notes_unfinished", ids.idea as string, { published: true });
    await live.update("projects", ids.project as string, { hidden: false });
    await live.update("notes_unfinished", ids.droppedIdea as string, { published: true });
    await live.admin`update projects set withdrawn_at = null where slug = 'retired'`;
    await live.update("repositories", ids.repository as string, { observed_visibility: "public" });
    await live.update("media_entries", ids.shelf as string, { private: false });
    await live.update("persona_facts", ids.private as string, { audience: "public" });
    await live.update("persona_facts", ids.unapproved as string, { approved_at: PAST });
    await live.admin`update persona_facts set revoked_at = null where label = 'Revoked'`;
    await live.admin`update persona_facts set expires_at = ${FUTURE} where label = 'Expired'`;
    await live.admin`update persona_facts set effective_to = ${FUTURE} where label = 'Ended'`;
    await live.admin`update persona_facts set effective_from = ${PAST} where label = 'Later'`;
    await live.admin`insert into pages (slug, title, body)
      values ('privacy', 'Privacy', ${says("No cookies for any capybara.")})`;
    await live.publish();

    for (const [word, url] of [
      ["bromeliad", "/writing/drafted"],
      ["tamarind", "/writing/pulled"],
      ["narwhal", "/unfinished#unfinished-hidden-idea"],
      ["pangolin", "/projects/veiled"],
      ["lemur", "/shelf"],
      ["capybara", "/privacy"],
      ["wombat", "/writing/unreleased"],
      ["coypu", "/unfinished#unfinished-dropped-idea"],
      ["vicuna", "/projects/retired"],
      ["numbat", "/projects/sealed"],
      ...["axolotl", "okapi", "dugong", "marmot", "ocelot", "caracal"].map((w) => [w, "/"]),
    ] as const) {
      const reply = await ask(word as string);
      expect([word, reply.cited, reply.seen.includes(word as string)]).toEqual([word, [url], true]);
      const hits = (await search(word as string)).map((hit) => hit.url);
      expect([word, hits]).toEqual([word, url === "/" ? [] : [url]]);
    }
    const voiced = await ask("serval");
    for (const word of ["kinkajou", "quokka", "coati"]) expect(voiced.seen).toContain(word);
    await unseen(["margay"]);
  }, 60_000);

  test("a fact stops at its end date with no new release", async () => {
    const until = new Date(Date.now() + 1500).toISOString();
    await live.insert("persona_facts", fact("Brief", "tapir", { effective_to: until }));
    await live.publish();
    expect((await ask("tapir")).cited).toEqual(["/"]);
    const late = await ask("tapir", () => Bun.sleep(1700));
    expect(late.body.kind).toBe("abstain");
    await unseen(["tapir"]);
  }, 20_000);

  test("a revoked fact stays until the release that drops it", async () => {
    await live.update("persona_facts", ids.fact as string, { revoked_at: PAST });
    expect((await ask("serval")).cited).toEqual(["/"]);
    await live.publish();
    await unseen(["serval"]);
  });

  test("a release that lands while the model answers withdraws the answer", async () => {
    const reply = await ask("kumquat", async () => {
      await live.admin`update articles set body = ${says("Rewritten.")} where slug = 'first'`;
      await live.publish();
    });
    expect([reply.body.kind, reply.cited]).toEqual(["abstain", []]);
    expect(reply.body.text).not.toContain("Sample answer");
  });

  test("going back to a release answers from its text again", async () => {
    await live.admin`update articles set body = ${says("All about gibbon.")} where slug = 'first'`;
    const old = await live.publish();
    await live.admin`update articles set body = ${says("All about lemming.")} where slug = 'first'`;
    await live.publish();
    await unseen(["gibbon"]);
    await live.rollback(old);
    expect((await ask("gibbon")).cited).toEqual(["/writing/first"]);
    await unseen(["lemming"]);
  });

  test("the chat switch and the AI setting are each obeyed at once", async () => {
    await live.features({ chat: false });
    expect((await ask("gibbon")).status).toBe(200);
    await live.publish();
    await refused("gibbon");
    await live.features({});
    await live.publish();
    expect((await ask("gibbon")).status).toBe(200);
    await setAi(false);
    await refused("gibbon");
    await setAi(true);
  });

  test("a feature that is off takes its passages out of the evidence", async () => {
    await live.features({ writing: false, rss: false });
    await live.publish();
    await unseen(["gibbon"]);
    expect((await ask("pangolin")).cited).toEqual(["/projects/veiled"]);
    await live.features({});
    await live.publish();
  });

  test("the database counts the budget before anything is retrieved", async () => {
    await live.admin`update settings set value = '0'::jsonb
      where key = 'chat_budget_visitor_per_hour'`;
    const reply = await ask("gibbon");
    expect([reply.status, reply.body]).toEqual([429, { error: "rate_limited" }]);
  });

  test("a database that cannot be reached is the bare answer", async () => {
    const down = { DATABASE_URL_WEB_READER: "postgres://web_reader:x@127.0.0.1:1/postgres" };
    const res = await chatResponse(
      new Request("http://x.test/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: "gibbon" }),
      }),
      {
        killed: false,
        provider: { answer: async () => ({ text: "", citations: [] }) },
        ...(({ aiEnabled, takeBudget, ...chat }) => ({ aiEnabled, takeBudget, chat }))(
          databaseChat(down),
        ),
        host: "x.test",
      },
    );
    expect([res.status, await res.json()]).toEqual([503, UNAVAILABLE]);
  });
});
