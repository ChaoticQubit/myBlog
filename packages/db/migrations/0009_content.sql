CREATE TABLE public.blobs (
  hash text PRIMARY KEY,
  mime text NOT NULL,
  bytes bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT blobs_hash_check CHECK (hash = encode(sha256(bytes), 'hex')),
  CONSTRAINT blobs_mime_check CHECK (mime IN ('image/webp', 'image/png', 'image/jpeg', 'application/pdf')),
  CONSTRAINT blobs_bytes_check CHECK (octet_length(bytes) BETWEEN 1 AND 10485760)
);

CREATE TABLE public.media_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  alt text NOT NULL DEFAULT '',
  caption text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT media_assets_name_check CHECK (name ~ '\S' AND length(name) <= 200),
  CONSTRAINT media_assets_alt_check CHECK (length(alt) <= 500),
  CONSTRAINT media_assets_caption_check CHECK (caption ~ '\S' AND length(caption) <= 500)
);

CREATE TABLE public.media_variants (
  asset_id uuid NOT NULL REFERENCES public.media_assets (id) ON DELETE CASCADE,
  width integer NOT NULL,
  height integer NOT NULL,
  blob_hash text NOT NULL REFERENCES public.blobs (hash),
  PRIMARY KEY (asset_id, width),
  CONSTRAINT media_variants_size_check CHECK (width BETWEEN 1 AND 10000 AND height BETWEEN 1 AND 10000)
);

CREATE INDEX media_variants_blob_idx ON public.media_variants (blob_hash);

CREATE TABLE public.articles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL,
  previous_slugs text[] NOT NULL DEFAULT '{}',
  title text NOT NULL DEFAULT '',
  summary text NOT NULL DEFAULT '',
  tags text[] NOT NULL DEFAULT '{}',
  state text NOT NULL DEFAULT 'draft',
  published_on date,
  updated_on date,
  body jsonb NOT NULL,
  seo_title text,
  seo_description text,
  social_asset_id uuid REFERENCES public.media_assets (id) ON DELETE SET NULL,
  noindex boolean NOT NULL DEFAULT false,
  session_book text,
  session_film text,
  session_game text,
  session_note text,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT articles_slug_key UNIQUE (slug),
  CONSTRAINT articles_slug_check CHECK (
    slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) <= 80 AND slug NOT IN ('index', 'feed', 'page')
  ),
  CONSTRAINT articles_previous_slugs_check CHECK (
    previous_slugs = '{}' OR (
      array_ndims(previous_slugs) = 1
      AND cardinality(previous_slugs) <= 50
      AND array_to_string(previous_slugs, ',', '?') ~ '^[a-z0-9]+(-[a-z0-9]+)*(,[a-z0-9]+(-[a-z0-9]+)*)*$'
      AND array_to_string(previous_slugs, ',', '?') !~ '[^,]{81}'
      AND length(array_to_string(previous_slugs, ',', '?'))
        - length(replace(array_to_string(previous_slugs, ',', '?'), ',', '')) = cardinality(previous_slugs) - 1
      AND NOT previous_slugs && ARRAY['index', 'feed', 'page']
      AND slug <> ALL (previous_slugs)
    )
  ),
  CONSTRAINT articles_title_check CHECK ((state = 'draft' OR title ~ '\S') AND length(title) <= 200),
  CONSTRAINT articles_summary_check CHECK ((state = 'draft' OR summary ~ '\S') AND length(summary) <= 500),
  CONSTRAINT articles_tags_check CHECK (
    tags = '{}' OR (
      array_ndims(tags) = 1
      AND cardinality(tags) <= 20
      AND array_position(tags, NULL) IS NULL
      AND array_to_string(tags, E'\x01') !~ '(^|\x01)\s*($|\x01)'
      AND array_to_string(tags, E'\x01') !~ '[^\x01]{41}'
    )
  ),
  CONSTRAINT articles_state_check CHECK (state IN ('draft', 'ready', 'withdrawn')),
  CONSTRAINT articles_published_on_check CHECK (state = 'draft' OR published_on IS NOT NULL),
  CONSTRAINT articles_updated_on_check CHECK (updated_on >= published_on),
  CONSTRAINT articles_years_check CHECK (
    published_on BETWEEN '1900-01-01' AND '2999-12-31' AND updated_on BETWEEN '1900-01-01' AND '2999-12-31'
  ),
  CONSTRAINT articles_body_check CHECK (
    coalesce(jsonb_typeof(body) = 'object' AND body -> 'version' = '1' AND jsonb_typeof(body -> 'blocks') = 'array', false)
    AND octet_length(body::text) <= 2097152
  ),
  CONSTRAINT articles_seo_check CHECK (
    (seo_title IS NULL OR (seo_title ~ '\S' AND length(seo_title) <= 200))
    AND (seo_description IS NULL OR (seo_description ~ '\S' AND length(seo_description) <= 500))
  ),
  CONSTRAINT articles_session_check CHECK (
    (session_book IS NULL OR (session_book ~ '\S' AND length(session_book) <= 200))
    AND (session_film IS NULL OR (session_film ~ '\S' AND length(session_film) <= 200))
    AND (session_game IS NULL OR (session_game ~ '\S' AND length(session_game) <= 200))
    AND (session_note IS NULL OR (session_note ~ '\S' AND length(session_note) <= 500))
  ),
  CONSTRAINT articles_version_check CHECK (version >= 1)
);

CREATE INDEX articles_social_asset_idx ON public.articles (social_asset_id);

CREATE FUNCTION public.articles_check_slugs() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('public.articles.slug', 0));
  IF cardinality(NEW.previous_slugs) <> (SELECT count(DISTINCT s) FROM unnest(NEW.previous_slugs) AS s)
    OR EXISTS (
      SELECT FROM public.articles a
      WHERE a.id <> NEW.id AND (NEW.slug = ANY (a.previous_slugs) OR a.slug = ANY (NEW.previous_slugs))
    )
  THEN
    RAISE EXCEPTION 'article slug collides with a previous slug'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'articles_previous_slugs_unique';
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION public.bump_version() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  NEW.version := OLD.version + 1;
  RETURN NEW;
END
$$;

CREATE TRIGGER articles_slugs BEFORE INSERT OR UPDATE OF slug, previous_slugs ON public.articles
  FOR EACH ROW EXECUTE FUNCTION public.articles_check_slugs();
CREATE TRIGGER articles_version BEFORE UPDATE ON public.articles
  FOR EACH ROW EXECUTE FUNCTION public.bump_version();

CREATE TABLE public.article_sources (
  article_id uuid NOT NULL REFERENCES public.articles (id) ON DELETE CASCADE,
  key text NOT NULL,
  owner text NOT NULL,
  repo text NOT NULL,
  commit text NOT NULL,
  path text NOT NULL,
  line_start integer,
  line_end integer,
  label text NOT NULL,
  is_primary boolean NOT NULL DEFAULT false,
  PRIMARY KEY (article_id, key),
  CONSTRAINT article_sources_key_check CHECK (key ~ '\S' AND length(key) <= 100),
  CONSTRAINT article_sources_owner_check CHECK (owner ~ '^[A-Za-z0-9]([A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$'),
  CONSTRAINT article_sources_repo_check CHECK (
    repo ~ '^[A-Za-z0-9._-]{1,100}$' AND repo NOT IN ('.', '..') AND repo !~ '\.git$'
  ),
  CONSTRAINT article_sources_commit_check CHECK (commit ~ '^[0-9a-f]{40}$'),
  CONSTRAINT article_sources_path_check CHECK (
    length(path) <= 1000 AND path !~ '(^|/)(\.\.?)?(/|$)' AND path !~ '[\\\x01-\x1f\x7f]'
  ),
  CONSTRAINT article_sources_lines_check CHECK (
    (line_start IS NULL AND line_end IS NULL)
    OR (line_start IS NOT NULL AND line_end IS NOT NULL AND line_start >= 1 AND line_start <= line_end)
  ),
  CONSTRAINT article_sources_label_check CHECK (label ~ '\S' AND length(label) <= 200)
);

CREATE UNIQUE INDEX article_sources_one_primary_idx ON public.article_sources (article_id) WHERE is_primary;

CREATE TABLE public.article_notes (
  article_id uuid NOT NULL REFERENCES public.articles (id) ON DELETE CASCADE,
  key text NOT NULL,
  kind text NOT NULL,
  text jsonb,
  source_key text,
  payload jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY (article_id, key),
  CONSTRAINT article_notes_source_fkey FOREIGN KEY (article_id, source_key)
    REFERENCES public.article_sources (article_id, key),
  CONSTRAINT article_notes_key_check CHECK (key ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(key) <= 100),
  CONSTRAINT article_notes_kind_check CHECK (kind IN ('text', 'source', 'compare')),
  CONSTRAINT article_notes_source_check CHECK ((kind = 'source') = (source_key IS NOT NULL)),
  CONSTRAINT article_notes_text_check CHECK (
    (kind <> 'text' OR text IS NOT NULL)
    AND (text IS NULL OR (jsonb_typeof(text) = 'array' AND octet_length(text::text) <= 100000))
  ),
  CONSTRAINT article_notes_payload_check CHECK (
    jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 100000
  )
);

CREATE INDEX article_notes_source_idx ON public.article_notes (article_id, source_key);

CREATE TABLE public.article_updates (
  article_id uuid NOT NULL REFERENCES public.articles (id) ON DELETE CASCADE,
  key text NOT NULL,
  on_date date NOT NULL,
  block_id text,
  kind text NOT NULL,
  previous text NOT NULL,
  current text NOT NULL,
  reason text NOT NULL,
  links jsonb NOT NULL DEFAULT '[]',
  PRIMARY KEY (article_id, key),
  CONSTRAINT article_updates_key_check CHECK (key ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(key) <= 80),
  CONSTRAINT article_updates_date_check CHECK (on_date BETWEEN '1900-01-01' AND '2999-12-31'),
  CONSTRAINT article_updates_block_check CHECK (block_id ~ '\S' AND length(block_id) <= 100),
  CONSTRAINT article_updates_kind_check CHECK (kind IN ('correction', 'judgement')),
  CONSTRAINT article_updates_text_check CHECK (
    previous ~ '\S' AND length(previous) <= 1000
    AND current ~ '\S' AND length(current) <= 1000
    AND reason ~ '\S' AND length(reason) <= 1000
  ),
  CONSTRAINT article_updates_links_check CHECK (
    CASE WHEN jsonb_typeof(links) = 'array' THEN jsonb_array_length(links) <= 10 ELSE false END
  )
);

CREATE TABLE public.article_revisions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  article_id uuid NOT NULL REFERENCES public.articles (id) ON DELETE CASCADE,
  saved_at timestamptz NOT NULL DEFAULT now(),
  snapshot jsonb NOT NULL,
  CONSTRAINT article_revisions_snapshot_check CHECK (
    jsonb_typeof(snapshot) = 'object' AND octet_length(snapshot::text) <= 4194304
  )
);

CREATE INDEX article_revisions_article_idx ON public.article_revisions (article_id, saved_at DESC);

CREATE TABLE public.notes_unfinished (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL,
  title text NOT NULL DEFAULT '',
  question text NOT NULL DEFAULT '',
  status text NOT NULL,
  last_touched date NOT NULL,
  next_experiment text,
  evidence jsonb NOT NULL DEFAULT '[]',
  project_slug text,
  published boolean NOT NULL DEFAULT false,
  body jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notes_unfinished_slug_key UNIQUE (slug),
  CONSTRAINT notes_unfinished_slug_check CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) <= 80),
  CONSTRAINT notes_unfinished_title_check CHECK ((NOT published OR title ~ '\S') AND length(title) <= 200),
  CONSTRAINT notes_unfinished_question_check CHECK ((NOT published OR question ~ '\S') AND length(question) <= 500),
  CONSTRAINT notes_unfinished_status_check CHECK (
    status IN ('exploring', 'paused', 'stopped', 'resumed', 'completed')
  ),
  CONSTRAINT notes_unfinished_date_check CHECK (last_touched BETWEEN '1900-01-01' AND '2999-12-31'),
  CONSTRAINT notes_unfinished_experiment_check CHECK (next_experiment ~ '\S' AND length(next_experiment) <= 500),
  CONSTRAINT notes_unfinished_evidence_check CHECK (
    CASE WHEN jsonb_typeof(evidence) = 'array' THEN jsonb_array_length(evidence) <= 10 ELSE false END
  ),
  CONSTRAINT notes_unfinished_project_check CHECK (
    project_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(project_slug) <= 80
  ),
  CONSTRAINT notes_unfinished_body_check CHECK (
    coalesce(jsonb_typeof(body) = 'object' AND body -> 'version' = '1' AND jsonb_typeof(body -> 'blocks') = 'array', false)
    AND octet_length(body::text) <= 2097152
  )
);

CREATE TABLE public.profile (
  id smallint PRIMARY KEY DEFAULT 1,
  name text NOT NULL,
  short_bio text,
  long_bio text,
  handles jsonb NOT NULL DEFAULT '[]',
  body jsonb NOT NULL DEFAULT '{"version": 1, "blocks": []}',
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT profile_single_row_check CHECK (id = 1),
  CONSTRAINT profile_name_check CHECK (name ~ '\S' AND length(name) <= 100),
  CONSTRAINT profile_short_bio_check CHECK (short_bio ~ '\S' AND length(short_bio) <= 300),
  CONSTRAINT profile_long_bio_check CHECK (long_bio ~ '\S' AND length(long_bio) <= 4000),
  CONSTRAINT profile_handles_check CHECK (
    CASE WHEN jsonb_typeof(handles) = 'array' THEN jsonb_array_length(handles) <= 10 ELSE false END
  ),
  CONSTRAINT profile_body_check CHECK (
    coalesce(jsonb_typeof(body) = 'object' AND body -> 'version' = '1' AND jsonb_typeof(body -> 'blocks') = 'array', false)
    AND octet_length(body::text) <= 2097152
  )
);

CREATE TABLE public.resume_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL,
  title text NOT NULL,
  organization text,
  start_date text,
  end_date text,
  description text,
  evidence jsonb NOT NULL DEFAULT '[]',
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT resume_entries_kind_check CHECK (kind IN ('role', 'education', 'project', 'skill')),
  CONSTRAINT resume_entries_title_check CHECK (title ~ '\S' AND length(title) <= 2000),
  CONSTRAINT resume_entries_organization_check CHECK (organization ~ '\S' AND length(organization) <= 2000),
  CONSTRAINT resume_entries_description_check CHECK (description ~ '\S' AND length(description) <= 2000),
  CONSTRAINT resume_entries_start_check CHECK (
    start_date ~ '^\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$'
  ),
  CONSTRAINT resume_entries_end_check CHECK (
    end_date = 'present' OR end_date ~ '^\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$'
  ),
  CONSTRAINT resume_entries_evidence_check CHECK (
    jsonb_typeof(evidence) = 'array' AND octet_length(evidence::text) <= 200000
  )
);

CREATE TABLE public.pages (
  slug text PRIMARY KEY,
  title text NOT NULL,
  body jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pages_slug_check CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) <= 80),
  CONSTRAINT pages_title_check CHECK (title ~ '\S' AND length(title) <= 200),
  CONSTRAINT pages_body_check CHECK (
    coalesce(jsonb_typeof(body) = 'object' AND body -> 'version' = '1' AND jsonb_typeof(body -> 'blocks') = 'array', false)
    AND octet_length(body::text) <= 2097152
  )
);

ALTER TABLE public.project_articles
  ADD COLUMN article_id uuid REFERENCES public.articles (id) ON DELETE CASCADE;

CREATE UNIQUE INDEX project_articles_article_idx ON public.project_articles (article_id, project_id)
  WHERE article_id IS NOT NULL;

CREATE TRIGGER media_assets_updated_at BEFORE UPDATE ON public.media_assets
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER articles_updated_at BEFORE UPDATE ON public.articles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER notes_unfinished_updated_at BEFORE UPDATE ON public.notes_unfinished
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER profile_updated_at BEFORE UPDATE ON public.profile
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER resume_entries_updated_at BEFORE UPDATE ON public.resume_entries
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER pages_updated_at BEFORE UPDATE ON public.pages
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'blobs', 'media_assets', 'media_variants', 'articles', 'article_sources', 'article_notes',
    'article_updates', 'article_revisions', 'notes_unfinished', 'profile', 'resume_entries', 'pages'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO owner_admin', t);
    EXECUTE format(
      'CREATE POLICY owner_admin_all ON public.%I FOR ALL TO owner_admin USING (true) WITH CHECK (true)',
      t
    );
  END LOOP;
END
$$;
