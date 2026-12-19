DO $$
BEGIN
  IF NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'migration role % must bypass row level security', current_user;
  END IF;
END
$$;

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;

DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['web_reader', 'indexer', 'owner_admin'] LOOP
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format(
        'CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT',
        r
      );
    END IF;
  END LOOP;
END
$$;

ALTER ROLE web_reader SET statement_timeout = '8s';
ALTER ROLE web_reader SET idle_in_transaction_session_timeout = '10s';
ALTER ROLE indexer SET statement_timeout = '60s';
ALTER ROLE indexer SET idle_in_transaction_session_timeout = '30s';

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO web_reader, indexer, owner_admin;
GRANT USAGE ON SCHEMA extensions TO indexer, owner_admin;

CREATE FUNCTION public.set_updated_at() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END
$$;

CREATE TABLE public.contact_links (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL,
  label text NOT NULL,
  url text NOT NULL,
  position integer NOT NULL DEFAULT 0,
  public boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contact_links_kind_check CHECK (kind IN ('email', 'github', 'linkedin', 'x', 'web', 'other')),
  CONSTRAINT contact_links_label_check CHECK (length(label) BETWEEN 1 AND 100),
  CONSTRAINT contact_links_url_check CHECK (url ~ '^(https://|mailto:)[^[:space:]]+$' AND length(url) <= 500)
);

CREATE TABLE public.sync_batches (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  status text NOT NULL DEFAULT 'running',
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  repository_count integer NOT NULL DEFAULT 0,
  error text,
  CONSTRAINT sync_batches_status_check CHECK (status IN ('running', 'complete', 'failed')),
  CONSTRAINT sync_batches_count_check CHECK (repository_count >= 0)
);

CREATE TABLE public.repositories (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  github_id bigint NOT NULL,
  owner text NOT NULL,
  name text NOT NULL,
  full_name text NOT NULL,
  html_url text NOT NULL,
  description text,
  language text,
  is_fork boolean NOT NULL DEFAULT false,
  is_archived boolean NOT NULL DEFAULT false,
  topics text[] NOT NULL DEFAULT '{}',
  observed_visibility text NOT NULL DEFAULT 'unknown',
  last_verified_at timestamptz,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  sync_batch_id bigint REFERENCES public.sync_batches (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT repositories_github_id_key UNIQUE (github_id),
  CONSTRAINT repositories_visibility_check CHECK (observed_visibility IN ('public', 'private', 'unknown')),
  CONSTRAINT repositories_url_check CHECK (html_url ~ '^https://github\.com/[^[:space:]]+$')
);

CREATE INDEX repositories_sync_batch_idx ON public.repositories (sync_batch_id);

CREATE TABLE public.projects (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug text NOT NULL,
  repository_id bigint REFERENCES public.repositories (id) ON DELETE RESTRICT,
  title_override text,
  summary_override text,
  description text,
  public_status text NOT NULL DEFAULT 'active',
  position integer NOT NULL DEFAULT 0,
  hidden boolean NOT NULL DEFAULT true,
  withdrawn_at timestamptz,
  demo_url text,
  links jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT projects_slug_key UNIQUE (slug),
  CONSTRAINT projects_repository_id_key UNIQUE (repository_id),
  CONSTRAINT projects_slug_check CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) <= 80),
  CONSTRAINT projects_status_check CHECK (public_status IN ('active', 'maintained', 'paused', 'archived')),
  CONSTRAINT projects_demo_url_check CHECK (demo_url IS NULL OR demo_url ~ '^https://[^[:space:]]+$'),
  CONSTRAINT projects_links_check CHECK (jsonb_typeof(links) = 'array')
);

CREATE INDEX projects_position_idx ON public.projects (position);

CREATE TABLE public.project_articles (
  project_id bigint NOT NULL REFERENCES public.projects (id) ON DELETE CASCADE,
  article_slug text NOT NULL,
  position integer NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, article_slug),
  CONSTRAINT project_articles_slug_check CHECK (article_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(article_slug) <= 120)
);

CREATE TABLE public.media_entries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL,
  title text NOT NULL,
  creator text,
  url text,
  note text,
  started_on date,
  finished_on date,
  private boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT media_entries_kind_check CHECK (kind IN ('book', 'film', 'game')),
  CONSTRAINT media_entries_title_check CHECK (length(title) BETWEEN 1 AND 300),
  CONSTRAINT media_entries_url_check CHECK (url IS NULL OR url ~ '^https://[^[:space:]]+$'),
  CONSTRAINT media_entries_dates_check CHECK (started_on IS NULL OR finished_on IS NULL OR finished_on >= started_on)
);

CREATE INDEX media_entries_kind_idx ON public.media_entries (kind, finished_on DESC NULLS FIRST);

CREATE TABLE public.resume_pdfs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  filename text NOT NULL,
  content bytea NOT NULL,
  sha256 text GENERATED ALWAYS AS (encode(sha256(content), 'hex')) STORED,
  size_bytes integer GENERATED ALWAYS AS (octet_length(content)) STORED,
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  approved_at timestamptz,
  active boolean NOT NULL DEFAULT false,
  activated_at timestamptz,
  CONSTRAINT resume_pdfs_filename_check CHECK (length(filename) BETWEEN 1 AND 200),
  CONSTRAINT resume_pdfs_content_check CHECK (
    octet_length(content) BETWEEN 8 AND 10485760
    AND substring(content FROM 1 FOR 5) = '\x255044462d'::bytea
  ),
  CONSTRAINT resume_pdfs_active_approved_check CHECK (NOT active OR (approved_at IS NOT NULL AND activated_at IS NOT NULL))
);

CREATE UNIQUE INDEX resume_pdfs_one_active_idx ON public.resume_pdfs ((true)) WHERE active;

CREATE TABLE public.persona_versions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  voice text NOT NULL,
  style_examples jsonb NOT NULL DEFAULT '[]',
  boundaries text NOT NULL DEFAULT '',
  published boolean NOT NULL DEFAULT false,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT persona_versions_examples_check CHECK (jsonb_typeof(style_examples) = 'array'),
  CONSTRAINT persona_versions_published_check CHECK (NOT published OR published_at IS NOT NULL)
);

CREATE UNIQUE INDEX persona_versions_one_published_idx ON public.persona_versions ((true)) WHERE published;

CREATE TABLE public.persona_facts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  label text NOT NULL,
  body text NOT NULL,
  audience text NOT NULL DEFAULT 'private',
  source text,
  effective_from timestamptz,
  effective_to timestamptz,
  approved_at timestamptz,
  expires_at timestamptz,
  revoked_at timestamptz,
  generation integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT persona_facts_audience_check CHECK (audience IN ('private', 'public')),
  CONSTRAINT persona_facts_label_check CHECK (length(label) BETWEEN 1 AND 200),
  CONSTRAINT persona_facts_dates_check CHECK (effective_from IS NULL OR effective_to IS NULL OR effective_to > effective_from),
  CONSTRAINT persona_facts_generation_check CHECK (generation >= 1)
);

CREATE TABLE public.search_passages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_type text NOT NULL,
  source_id text NOT NULL,
  revision text NOT NULL DEFAULT '',
  anchor text NOT NULL DEFAULT '',
  url text NOT NULL,
  title text NOT NULL,
  text text NOT NULL,
  tsv tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(title, '')), 'A')
    || setweight(to_tsvector('english', coalesce(text, '')), 'B')
  ) STORED,
  embedding extensions.vector(384),
  embedding_version text,
  audience text NOT NULL DEFAULT 'private',
  generation integer NOT NULL DEFAULT 1,
  valid boolean NOT NULL DEFAULT true,
  indexed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT search_passages_source_type_check CHECK (
    source_type IN ('essay', 'project', 'page', 'update', 'unfinished', 'resume', 'fact', 'media', 'alias')
  ),
  CONSTRAINT search_passages_audience_check CHECK (audience IN ('public', 'chat', 'private')),
  CONSTRAINT search_passages_generation_check CHECK (generation >= 1),
  CONSTRAINT search_passages_url_check CHECK (url ~ '^/[^[:space:]]*$' OR url ~ '^https://[^[:space:]]+$'),
  CONSTRAINT search_passages_embedding_version_check CHECK (embedding IS NULL OR embedding_version IS NOT NULL)
);

CREATE UNIQUE INDEX search_passages_source_idx ON public.search_passages (source_type, source_id, revision, anchor);
CREATE INDEX search_passages_tsv_idx ON public.search_passages USING gin (tsv);
CREATE INDEX search_passages_title_trgm_idx ON public.search_passages USING gin (title extensions.gin_trgm_ops);
CREATE INDEX search_passages_text_trgm_idx ON public.search_passages USING gin (text extensions.gin_trgm_ops);
CREATE INDEX search_passages_embedding_idx ON public.search_passages USING hnsw (embedding extensions.vector_cosine_ops);

CREATE TABLE public.settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  public boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT settings_key_check CHECK (key ~ '^[a-z][a-z0-9_]{0,63}$')
);

INSERT INTO public.settings (key, value, public) VALUES
  ('ai_enabled', 'false', true),
  ('chat_budget_global_per_hour', '100', false),
  ('chat_budget_visitor_per_hour', '10', false);

CREATE TABLE public.chat_budget (
  scope text NOT NULL,
  window_start timestamptz NOT NULL,
  requests integer NOT NULL DEFAULT 0,
  PRIMARY KEY (scope, window_start),
  CONSTRAINT chat_budget_requests_check CHECK (requests >= 0),
  CONSTRAINT chat_budget_scope_check CHECK (scope = 'global' OR scope ~ '^visitor:[A-Za-z0-9_-]{8,64}$')
);

CREATE INDEX chat_budget_window_idx ON public.chat_budget (window_start);

CREATE TABLE public.audit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor text NOT NULL DEFAULT 'owner',
  action text NOT NULL,
  subject_type text,
  subject_id text,
  detail jsonb NOT NULL DEFAULT '{}',
  CONSTRAINT audit_events_action_check CHECK (length(action) BETWEEN 1 AND 100),
  CONSTRAINT audit_events_detail_check CHECK (jsonb_typeof(detail) = 'object')
);

CREATE INDEX audit_events_occurred_idx ON public.audit_events (occurred_at DESC);

CREATE TRIGGER contact_links_updated_at BEFORE UPDATE ON public.contact_links
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER repositories_updated_at BEFORE UPDATE ON public.repositories
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER projects_updated_at BEFORE UPDATE ON public.projects
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER media_entries_updated_at BEFORE UPDATE ON public.media_entries
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER persona_versions_updated_at BEFORE UPDATE ON public.persona_versions
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER persona_facts_updated_at BEFORE UPDATE ON public.persona_facts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER settings_updated_at BEFORE UPDATE ON public.settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE VIEW public.public_contact_links WITH (security_barrier = true) AS
SELECT c.id, c.kind, c.label, c.url, c.position
FROM public.contact_links c
WHERE c.public;

CREATE VIEW public.public_projects WITH (security_barrier = true) AS
SELECT
  p.id,
  p.slug,
  coalesce(p.title_override, r.name, p.slug) AS title,
  coalesce(p.summary_override, r.description) AS summary,
  p.description,
  p.public_status,
  p.position,
  p.demo_url,
  p.links,
  r.html_url AS repository_url,
  r.language,
  r.topics
FROM public.projects p
LEFT JOIN public.repositories r ON r.id = p.repository_id
WHERE NOT p.hidden
  AND p.withdrawn_at IS NULL
  AND (p.repository_id IS NULL OR r.observed_visibility = 'public');

CREATE VIEW public.public_project_articles WITH (security_barrier = true) AS
SELECT a.project_id, a.article_slug, a.position
FROM public.project_articles a
JOIN public.public_projects p ON p.id = a.project_id;

CREATE VIEW public.public_media WITH (security_barrier = true) AS
SELECT m.id, m.kind, m.title, m.creator, m.url, m.note, m.started_on, m.finished_on
FROM public.media_entries m
WHERE NOT m.private;

CREATE VIEW public.active_resume_pdf WITH (security_barrier = true) AS
SELECT d.id, d.filename, d.content, d.sha256, d.size_bytes, d.uploaded_at, d.activated_at
FROM public.resume_pdfs d
WHERE d.active AND d.approved_at IS NOT NULL AND d.approved_at <= now();

CREATE VIEW public.public_persona_version WITH (security_barrier = true) AS
SELECT v.id, v.voice, v.style_examples, v.boundaries, v.published_at
FROM public.persona_versions v
WHERE v.published;

CREATE VIEW public.public_persona_facts WITH (security_barrier = true) AS
SELECT f.id, f.label, f.body, f.source, f.effective_from, f.effective_to, f.generation
FROM public.persona_facts f
WHERE f.audience = 'public'
  AND f.approved_at IS NOT NULL AND f.approved_at <= now()
  AND f.revoked_at IS NULL
  AND (f.expires_at IS NULL OR f.expires_at > now())
  AND (f.effective_from IS NULL OR f.effective_from <= now())
  AND (f.effective_to IS NULL OR f.effective_to > now());

CREATE VIEW public.public_search_passages WITH (security_barrier = true) AS
SELECT s.id, s.source_type, s.source_id, s.revision, s.anchor, s.url, s.title, s.text, s.generation
FROM public.search_passages s
WHERE s.audience = 'public' AND s.valid;

CREATE VIEW public.public_settings WITH (security_barrier = true) AS
SELECT t.key, t.value
FROM public.settings t
WHERE t.public;

CREATE FUNCTION public.search_passages_query(
  p_query text,
  p_embedding extensions.vector(384) DEFAULT NULL,
  p_limit integer DEFAULT 20
) RETURNS TABLE (
  passage_id bigint,
  source_type text,
  source_id text,
  anchor text,
  url text,
  title text,
  passage text,
  method text,
  score real
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  q text := left(btrim(coalesce(p_query, '')), 200);
  lim integer := least(greatest(coalesce(p_limit, 20), 1), 50);
BEGIN
  IF q = '' AND p_embedding IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
  (SELECT p.id, p.source_type, p.source_id, p.anchor, p.url, p.title, p.text,
          'fulltext'::text, ts_rank_cd(p.tsv, wq)::real AS s
   FROM public.search_passages p, websearch_to_tsquery('english', q) wq
   WHERE q <> '' AND p.audience = 'public' AND p.valid AND p.tsv @@ wq
   ORDER BY s DESC LIMIT lim)
  UNION ALL
  (SELECT p.id, p.source_type, p.source_id, p.anchor, p.url, p.title, p.text,
          'fuzzy'::text, greatest(similarity(p.title, q), word_similarity(q, p.text))::real AS s
   FROM public.search_passages p
   WHERE q <> '' AND p.audience = 'public' AND p.valid AND (p.title % q OR q <% p.text)
   ORDER BY s DESC LIMIT lim)
  UNION ALL
  (SELECT p.id, p.source_type, p.source_id, p.anchor, p.url, p.title, p.text,
          'semantic'::text, (1 - (p.embedding <=> p_embedding))::real AS s
   FROM public.search_passages p
   WHERE p_embedding IS NOT NULL AND p.embedding IS NOT NULL AND p.audience = 'public' AND p.valid
   ORDER BY p.embedding <=> p_embedding LIMIT lim);
END
$$;

CREATE FUNCTION public.chat_budget_take(p_visitor text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  enabled jsonb;
  global_cap integer;
  visitor_cap integer;
  win timestamptz := date_trunc('hour', now());
  taken integer;
BEGIN
  IF p_visitor IS NULL OR p_visitor !~ '^[A-Za-z0-9_-]{8,64}$' THEN
    RAISE EXCEPTION 'invalid visitor key' USING ERRCODE = '22023';
  END IF;

  SELECT s.value INTO enabled FROM public.settings s WHERE s.key = 'ai_enabled';
  IF enabled IS DISTINCT FROM 'true'::jsonb THEN
    RETURN false;
  END IF;

  SELECT CASE WHEN jsonb_typeof(s.value) = 'number' THEN (s.value #>> '{}')::numeric::integer END
    INTO global_cap FROM public.settings s WHERE s.key = 'chat_budget_global_per_hour';
  SELECT CASE WHEN jsonb_typeof(s.value) = 'number' THEN (s.value #>> '{}')::numeric::integer END
    INTO visitor_cap FROM public.settings s WHERE s.key = 'chat_budget_visitor_per_hour';
  global_cap := coalesce(global_cap, 100);
  visitor_cap := coalesce(visitor_cap, 10);
  IF global_cap < 1 OR visitor_cap < 1 THEN
    RETURN false;
  END IF;

  DELETE FROM public.chat_budget b WHERE b.window_start < win - interval '2 days';

  INSERT INTO public.chat_budget AS b (scope, window_start, requests)
  VALUES ('global', win, 1)
  ON CONFLICT (scope, window_start) DO UPDATE SET requests = b.requests + 1
  WHERE b.requests < global_cap
  RETURNING b.requests INTO taken;
  IF taken IS NULL THEN
    RETURN false;
  END IF;

  taken := NULL;
  INSERT INTO public.chat_budget AS b (scope, window_start, requests)
  VALUES ('visitor:' || p_visitor, win, 1)
  ON CONFLICT (scope, window_start) DO UPDATE SET requests = b.requests + 1
  WHERE b.requests < visitor_cap
  RETURNING b.requests INTO taken;
  IF taken IS NULL THEN
    UPDATE public.chat_budget b SET requests = b.requests - 1
    WHERE b.scope = 'global' AND b.window_start = win;
    RETURN false;
  END IF;

  RETURN true;
END
$$;

DO $$
DECLARE
  r text;
  t text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', r);
    END IF;
  END LOOP;

  REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
  REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;
  REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC;
  ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

  FOR t IN SELECT c.relname FROM pg_class c
           WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
END
$$;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.contact_links, public.sync_batches, public.repositories, public.projects,
  public.project_articles, public.media_entries, public.resume_pdfs, public.persona_versions,
  public.persona_facts, public.search_passages, public.settings, public.chat_budget
TO owner_admin;
GRANT SELECT, INSERT ON public.audit_events TO owner_admin;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.search_passages TO indexer;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'contact_links', 'sync_batches', 'repositories', 'projects', 'project_articles',
    'media_entries', 'resume_pdfs', 'persona_versions', 'persona_facts', 'search_passages',
    'settings', 'chat_budget'
  ] LOOP
    EXECUTE format(
      'CREATE POLICY owner_admin_all ON public.%I FOR ALL TO owner_admin USING (true) WITH CHECK (true)',
      t
    );
  END LOOP;
END
$$;

CREATE POLICY owner_admin_select ON public.audit_events FOR SELECT TO owner_admin USING (true);
CREATE POLICY owner_admin_insert ON public.audit_events FOR INSERT TO owner_admin WITH CHECK (true);
CREATE POLICY indexer_all ON public.search_passages FOR ALL TO indexer USING (true) WITH CHECK (true);

GRANT SELECT ON
  public.public_contact_links, public.public_projects, public.public_project_articles,
  public.public_media, public.active_resume_pdf, public.public_persona_version,
  public.public_persona_facts, public.public_search_passages, public.public_settings
TO web_reader, owner_admin;

GRANT EXECUTE ON FUNCTION public.chat_budget_take(text) TO web_reader;
GRANT EXECUTE ON FUNCTION public.search_passages_query(text, extensions.vector, integer) TO web_reader;
