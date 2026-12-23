import { connect } from "../packages/db/src/client";
import { type Scratch, seedFixtureSite } from "./scratch-db";

const EXTRA = [
  `insert into sync_batches (status, repository_count) values ('complete', 1)`,
  `insert into project_articles (project_id, article_slug)
     select id, 'a-sample-essay' from projects order by id limit 1`,
  `insert into persona_versions (voice, style_examples, boundaries)
     values ('Plain and short.', '["Sample."]'::jsonb, 'No guesses.')`,
  `insert into persona_facts (label, body, audience) values ('Sample fact', 'It is made up.', 'private')`,
  `insert into search_passages (source_type, source_id, revision, anchor, url, title, text, audience)
     values ('page', 'sample', '1', '', '/writing/sample', 'Sample', 'Sample words.', 'public')`,
  `insert into chat_budget (scope, window_start, requests) values ('global', '2026-01-01', 1)`,
  `insert into audit_events (actor, action) values ('owner', 'sample')`,
  `insert into article_revisions (article_id, snapshot)
     select id, '{"title":"An earlier title"}'::jsonb from articles order by slug limit 1`,
  `insert into article_sources (article_id, key, owner, repo, commit, path, label)
     select id, 'sample-source', 'sample-person', 'sample', repeat('a', 40), 'a.ts', 'Sample source'
     from articles order by slug limit 1`,
  `insert into article_notes (article_id, key, kind, text)
     select id, 'sample-note', 'text', '[{"type":"text","text":"A side note."}]'::jsonb
     from articles order by slug limit 1
     on conflict do nothing`,
  `insert into article_updates (article_id, key, on_date, kind, previous, current, reason)
     select id, 'sample-update', '2026-01-02', 'correction', 'Old', 'New', 'It was wrong.'
     from articles order by slug limit 1
     on conflict do nothing`,
  `insert into notes_unfinished (slug, title, question, status, last_touched, body)
     values ('sample-question', 'A question', 'Why?', 'exploring', '2026-01-02',
       '{"version":1,"blocks":[]}'::jsonb)
     on conflict do nothing`,
  `insert into profile (id, name, short_bio, long_bio) values (1, 'Sample Person', 'Short.', 'Long.')
     on conflict do nothing`,
  `insert into resume_entries (kind, title, organization, start_date, description)
     values ('role', 'Sample role', 'Sample Works', '2020', 'Built sample things.')`,
  `insert into pages (slug, title, body) values ('about', 'About', '{"version":1,"blocks":[]}'::jsonb)
     on conflict do nothing`,
];

/**
 * The fixture site, released, and at least one row in every table of the public schema.
 */
export async function fillEveryTable(scratch: Scratch): Promise<void> {
  await seedFixtureSite(scratch);
  const root = connect("owner_admin", { DATABASE_URL_OWNER_ADMIN: scratch.urlFor() });
  try {
    for (const statement of EXTRA) await root.sql.unsafe(statement);
  } finally {
    await root.close();
  }
}
