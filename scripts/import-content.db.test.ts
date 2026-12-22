import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Doc, Inline } from "../packages/blocks/src/model";
import { parseFrontMatter } from "../packages/content/src/frontmatter";
import { renderEssay } from "../packages/content/src/render";
import { diff } from "../packages/site/src/diff";
import { readLive } from "../packages/site/src/live";
import { release } from "../packages/site/src/release";
import {
  bodyOf,
  collapse,
  contentCopy,
  count,
  essay,
  everything,
  FIXTURES,
  folder,
  newText,
  oldText,
  run,
  seedProjects,
  skipReason,
  sql,
  useDatabase,
  working,
  written,
} from "./import-content.harness";

describe.skipIf(skipReason !== "")("import-content", () => {
  useDatabase();

  test("a dry run says what it would do and writes nothing", async () => {
    await seedProjects("sift", "md2x", "troupekit");
    const result = await run(FIXTURES, false);
    expect(result.created.length).toBe(15);
    expect(result.output).toContain("would create article where-does-an-agent-wake-up");
    expect(result.output).toContain("dry run, nothing was written: 15 to create");
    expect(await written()).toBe(0);
  });

  test("imports all of fixtures/, and the admin then reads it with no problem", async () => {
    await seedProjects("sift", "md2x", "troupekit");
    const result = await run(FIXTURES);
    expect(result.skipped).toEqual([]);
    expect(await count("articles")).toBe(7);
    expect(await count("notes_unfinished")).toBe(2);
    expect(await count("profile")).toBe(1);
    expect(await count("resume_entries")).toBe(4);
    expect(await count("pages")).toBe(1);
    expect((await working()).problems).toEqual([]);

    const links = await sql`
      select p.slug as project, pa.article_slug as article, a.slug as matched
      from project_articles pa join projects p on p.id = pa.project_id
      left join articles a on a.id = pa.article_id order by 1`;
    expect([...links]).toEqual(
      [
        ["md2x", "one-markdown-file-five-exits"],
        ["sift", "the-second-life-of-a-saved-link"],
        ["troupekit", "where-does-an-agent-wake-up"],
      ].map(([project, article]) => ({ project, article, matched: article })),
    );
    const updates = await sql`
      select key, block_id is not null as placed from article_updates order by key`;
    expect([...updates]).toEqual([
      { key: "sample-date-correction", placed: false },
      { key: "sample-scope-judgement", placed: true },
      { key: "sample-vanished-section", placed: false },
    ]);
    const notes = await sql`
      select key, kind, source_key, text is not null as written, payload ? 'excerpt' as excerpt,
        payload ? 'outputs' as outputs from article_notes order by key`;
    expect([...notes]).toEqual([
      {
        key: "layouts",
        kind: "compare",
        source_key: null,
        written: true,
        excerpt: false,
        outputs: true,
      },
      {
        key: "restart",
        kind: "source",
        source_key: "restart-worker",
        written: true,
        excerpt: true,
        outputs: false,
      },
    ]);
    const states = await sql`select state, count(*)::int as n from articles group by 1 order by 1`;
    expect([...states]).toEqual([
      { state: "draft", n: 1 },
      { state: "ready", n: 5 },
      { state: "withdrawn", n: 1 },
    ]);
    const [entry] = await sql`
      select to_char(max(updated_at) at time zone 'UTC', 'YYYY-MM-DD') as updated
      from resume_entries`;
    expect(entry?.updated).toBe("2026-01-15");
    expect(result.warnings.join("\n")).toContain('names section "a-heading-that-was-removed"');
  }, 60_000);

  test("everything imported can go live in one release, and nothing is left to publish", async () => {
    await seedProjects("sift", "md2x", "troupekit");
    await run(FIXTURES);
    const { snapshots } = await working();
    expect(await release({ sql }, diff(snapshots, []), null)).toMatchObject({ state: "applied" });
    const live = await readLive({ sql });
    expect(diff(snapshots, live)).toEqual([]);
    const states = live.flatMap((item) => (item.kind === "article" ? [item.data.state] : []));
    expect(states.sort()).toEqual([...Array(5).fill("published"), "withdrawn"]);
  });

  test("stores the same visible text the old renderer showed, for every fixture", async () => {
    await run(FIXTURES);
    let compared = 0;
    for (const name of readdirSync(join(FIXTURES, "essays"))) {
      const raw = readFileSync(join(FIXTURES, "essays", name), "utf8");
      const { front, body } = parseFrontMatter(raw);
      const [row] = await sql`select body, id from articles where slug = ${front.slug}`;
      expect(newText(row?.body as Doc)).toBe(await oldText(body));
      const { footnotes } = await renderEssay(body);
      const notes = await sql`
        select text from article_notes where article_id = ${row?.id} order by key`;
      const kept = notes.map((note) =>
        newText({
          version: 1,
          blocks: [{ id: "n" as never, type: "paragraph", content: note.text as Inline[] }],
        }),
      );
      expect(kept.sort()).toEqual(footnotes.map(collapse).sort());
      compared += 1;
    }
    for (const name of readdirSync(join(FIXTURES, "unfinished"))) {
      const raw = readFileSync(join(FIXTURES, "unfinished", name), "utf8");
      const [row] = await sql`
        select body from notes_unfinished where slug = ${name.replace(/\.md$/, "")}`;
      expect(newText(row?.body as Doc)).toBe(await oldText(bodyOf(raw)));
      compared += 1;
    }
    const [about] = await sql`select body from profile`;
    const aboutRaw = readFileSync(join(FIXTURES, "about.md"), "utf8");
    expect(newText(about?.body as Doc)).toBe(await oldText(bodyOf(aboutRaw)));
    const [page] = await sql`select body from pages where slug = 'privacy'`;
    expect(newText(page?.body as Doc)).toBe(
      await oldText(readFileSync(join(FIXTURES, "privacy.md"), "utf8")),
    );
    expect(compared).toBe(9);
  }, 60_000);

  test("differs from the old renderer only by callout markers and code captions", async () => {
    const body = [
      "## Head `code` & <b>bold</b>",
      "A [link](https://example.com), [ref][r], [unsafe](javascript:x), https://example.com/bare",
      "and www.example.com ![alt](pic.png) <span>kept</span> ~~gone~~ 日本語 \u00a0 &amp; end.",
      "[r]: /about",
      "> [!warning]\n> Careful.",
      "- [ ] task\n- [x] done\n\n1. one\n2. two\n   - nested",
      "| a | b |\n|---|---|\n| 1 | 2 | 3 |",
      '```js caption="Cap"\nconst a = "<b>";\n```',
      "<div>block html</div>",
    ].join("\n\n");
    await run(folder({ "writing/a.md": essay("a", "", body).replaceAll("\n", "\r\n") }));
    const [row] = await sql`select body from articles`;
    const listed = (await oldText(body)).replace("[!warning] ", "");
    const shown = collapse(newText(row?.body as Doc).replace("Cap", ""));
    expect(shown).toBe(listed);
  });

  test("imports a folder named content the same way", async () => {
    await seedProjects("sift", "md2x", "troupekit");
    const result = await run(contentCopy());
    expect(result.created.length).toBe(15);
    expect((await working()).problems).toEqual([]);
  }, 60_000);

  test("a second run changes nothing at all", async () => {
    await seedProjects("sift", "md2x", "troupekit");
    await run(FIXTURES);
    const before = await everything();
    const again = await run(FIXTURES);
    expect(again.created).toEqual([]);
    expect(again.skipped).toEqual([]);
    expect(again.unchanged.length).toBe(15);
    expect(await everything()).toBe(before);
  }, 60_000);

  test("keeps what the owner changed, removed or renamed since the import", async () => {
    await seedProjects("sift", "md2x", "troupekit");
    await run(FIXTURES);
    await sql`update articles set title = 'Mine now' where slug = 'a-renamed-sample-essay'`;
    await sql`update article_notes set payload = '{"excerpt": "mine"}' where key = 'restart'`;
    await sql`delete from articles where slug = 'one-markdown-file-five-exits'`;
    await sql`update notes_unfinished set slug = 'new-name' where slug = 'sample-paused-experiment'`;
    await sql`update resume_entries set title = 'Mine' where position = 0`;
    await sql`
      delete from project_articles where article_slug = 'the-second-life-of-a-saved-link'`;
    const before = await everything();

    const again = await run(FIXTURES);
    expect(again.created).toEqual([]);
    expect(again.skipped.map((line) => line.split(":")[0]).sort()).toEqual([
      "article a-renamed-sample-essay",
      "article one-markdown-file-five-exits",
      "article where-does-an-agent-wake-up",
      "resume",
      "unfinished sample-paused-experiment",
    ]);
    expect(await everything()).toBe(before);
  }, 60_000);

  test("never overwrites a row that was there before the first import", async () => {
    await sql`
      insert into pages (slug, title, body)
      values ('privacy', 'My page', '{"version": 1, "blocks": []}')`;
    const result = await run(FIXTURES);
    expect(result.skipped).toEqual([
      "page privacy: the database differs from fixtures/privacy.md; left as it is",
    ]);
    const [page] = await sql`select title from pages`;
    expect(page?.title).toBe("My page");
  });

  test("links a project on a later run, once the project exists", async () => {
    const first = await run(FIXTURES);
    expect(first.warnings.join("\n")).toContain('project "troupekit" is not in the database');
    expect(await count("project_articles")).toBe(0);
    await seedProjects("troupekit");
    const second = await run(FIXTURES);
    expect(second.created).toEqual(["link troupekit to where-does-an-agent-wake-up"]);
    expect(await count("project_articles")).toBe(1);
  }, 60_000);

  test("fills article_id on a link that only had the slug", async () => {
    await seedProjects("troupekit");
    await sql`
      insert into project_articles (project_id, article_slug)
      select id, 'a-renamed-sample-essay' from projects`;
    await run(FIXTURES);
    const [row] = await sql`
      select a.slug from project_articles pa join articles a on a.id = pa.article_id
      where pa.article_slug = 'a-renamed-sample-essay'`;
    expect(row?.slug).toBe("a-renamed-sample-essay");
  });

  test("a file it cannot read stops the run before anything is written", async () => {
    const from = contentCopy();
    writeFileSync(join(from, "writing", "broken.md"), "---\nslug: broken\n---\n\nSECRET\n");
    await expect(run(from)).rejects.toThrow("content/writing/broken.md: front matter summary");
    expect(await written()).toBe(0);
  });

  test("reports by name everything it changes or cannot keep", async () => {
    const extra = [
      "projects: [ghost]",
      "mood: fine",
      "session:",
      "  sources:",
      "    - id: src",
      "      repository: octo/repo",
      `      commit: "${"a".repeat(40)}"`,
      "      path: a.ts",
      "      label: L",
      "# a private remark",
      "notes:",
      "  - id: both",
      "    kind: source",
      "    source: src",
      "    excerpt: E",
      "  - id: loose",
      "    kind: source",
      "    source: src",
      "updates:",
      "  - { id: here, date: 2026-02-01, section: a-part, type: correction, previous: p, current: c, reason: r }",
      "  - { id: gone, date: '2026-02-02T10:00:00Z', section: no-part, type: judgement, previous: p, current: c, reason: r }",
      "",
    ].join("\n");
    const body = [
      "## A part",
      "Text[^both] more[^Mixed] and[^empty] with ![a chart](chart.png).",
      "[^both]: Written **beside** the source.",
      "[^Mixed]: first",
      "[^mixed]: SECOND-SECRET",
      "[^empty]:",
      "[^spare]: Spare text.",
    ].join("\n\n");
    const from = folder({
      "writing/a.md": essay("a", extra, body),
      "about.md": "---\nname: Someone\n---\n\nHello[^f].\n\n[^f]: Foot.\n",
      "resume.yaml":
        "name: Another\nupdated: 2026\nmotto: x\nentries:\n  - kind: skill\n    title: S\n    level: high\n",
    });
    const result = await run(from);
    const said = result.output;
    for (const part of [
      "content/writing/a.md: unknown key mood is not imported",
      "content/writing/a.md: comments in the front matter are not imported",
      "[^Mixed] and [^mixed] differ only in case",
      'note "spare" is never cited by the body',
      'note "loose" is never cited by the body',
      'note "loose" has no footnote [^loose] in the body',
      'note "empty" is cited but has no text',
      'image dropped: alt "a chart", address "chart.png"',
      'update "gone" names section "no-part"',
      'update "gone" date has a time of day',
      'project "ghost" is not in the database',
      "article a: the admin will refuse to publish notes[",
      "content/about.md: footnotes can only be notes in an essay",
      "unknown key motto is not imported",
      "unknown key entries[0].level is not imported",
      "the résumé name is not stored",
      "updated is not a full day; it is stored as 2026-01-01",
    ]) {
      expect(said).toContain(part);
    }
    expect(said).not.toContain("SECOND-SECRET");
    expect(said).not.toContain("Written");
    expect(said).toMatch(/warning: content\/writing\/a\.md:\d+: image dropped/);
    const line = Number(/content\/writing\/a\.md:(\d+): image dropped/.exec(said)?.[1]);
    expect(essay("a", extra, body).split("\n")[line - 1]).toContain("chart.png");

    const [both] = await sql`
      select source_key, payload, text::text as text from article_notes where key = 'both'`;
    expect(both?.source_key).toBe("src");
    expect(both?.payload).toEqual({ excerpt: "E" });
    expect(both?.text).toContain("beside");
    const updates = await sql`
      select u.key, u.block_id, a.body -> 'blocks' -> 0 ->> 'id' as heading
      from article_updates u join articles a on a.id = u.article_id order by u.key`;
    expect(updates.map((u) => [u.key, u.block_id === u.heading])).toEqual([
      ["gone", false],
      ["here", true],
    ]);
    const [about] = await sql`select body from profile`;
    expect(newText(about?.body as Doc)).toBe("Hello[1]. [1] Foot.");
  });

  test("a failure in the middle rolls everything back", async () => {
    await sql.unsafe(`
      create function refuse() returns trigger language plpgsql as
        $$ begin raise exception 'no room'; end $$;
      create trigger refuse before insert on profile for each row execute function refuse();`);
    try {
      await expect(run(FIXTURES)).rejects.toThrow(
        "fixtures/about.md: the database refused profile: no room",
      );
      expect(await written()).toBe(0);
    } finally {
      await sql.unsafe("drop function refuse() cascade");
    }
  });

  test.each([
    ["articles", `jsonb_set(new.body, '{blocks,0,content,0,text}', '"changed"')`],
    ["pages", `jsonb_set(new.body, '{blocks,0,content,0,text}', '"changed"')`],
  ])("stored text that differs from the source in %s rolls everything back", async (table, to) => {
    await sql.unsafe(`
      create function alter_text() returns trigger language plpgsql as
        $$ begin new.body := ${to}; return new; end $$;
      create trigger alter_text before insert on ${table}
        for each row execute function alter_text();`);
    try {
      await expect(run(FIXTURES)).rejects.toThrow(/did not match after writing: visible text/);
      expect(await written()).toBe(0);
    } finally {
      await sql.unsafe("drop function alter_text() cascade");
    }
  });

  test.each([
    ["articles", "title"],
    ["resume_entries", "description"],
  ])("a %s row stored with another %s rolls everything back", async (table, column) => {
    await sql.unsafe(`
      create function alter_row() returns trigger language plpgsql as
        $$ begin new.${column} := 'changed'; return new; end $$;
      create trigger alter_row before insert on ${table}
        for each row execute function alter_row();`);
    try {
      await expect(run(FIXTURES)).rejects.toThrow(
        "the stored rows are not the rows that were written",
      );
      expect(await written()).toBe(0);
    } finally {
      await sql.unsafe("drop function alter_row() cascade");
    }
  });
});
