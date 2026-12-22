CREATE TABLE public.snapshot_passages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  hash text NOT NULL,
  kind text NOT NULL,
  item_id text NOT NULL,
  anchor text NOT NULL,
  source_type text NOT NULL,
  source_id text NOT NULL,
  url text NOT NULL,
  title text NOT NULL,
  text text NOT NULL,
  tsv tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(title, '')), 'A')
    || setweight(to_tsvector('english', coalesce(text, '')), 'B')
  ) STORED,
  embedding extensions.vector(384),
  embedding_version text,
  published_on date,
  effective_from timestamptz,
  effective_to timestamptz,
  CONSTRAINT snapshot_passages_anchor_key UNIQUE (hash, anchor),
  CONSTRAINT snapshot_passages_snapshot_fkey FOREIGN KEY (hash, kind, item_id)
    REFERENCES public.snapshots (hash, kind, item_id),
  CONSTRAINT snapshot_passages_source_type_check CHECK (
    source_type IN ('essay', 'update', 'project', 'page', 'unfinished', 'resume', 'fact', 'shelf')
    AND (source_type = 'fact') = (kind = 'fact')
  ),
  CONSTRAINT snapshot_passages_url_check CHECK (url ~ '^/[^[:space:]]*$'),
  CONSTRAINT snapshot_passages_size_check CHECK (
    length(anchor) <= 200
    AND length(title) BETWEEN 1 AND 500
    AND length(text) BETWEEN 1 AND 1800
  ),
  CONSTRAINT snapshot_passages_embedding_version_check CHECK (
    embedding IS NULL OR embedding_version IS NOT NULL
  )
);

CREATE FUNCTION public.live_passages() RETURNS SETOF public.snapshot_passages
LANGUAGE sql STABLE
AS $$
  SELECT p.*
  FROM public.live_items l
  JOIN public.snapshot_passages p ON p.hash = l.hash
  JOIN public.live_items site ON site.kind = 'site' AND site.item_id = 'site'
  JOIN public.snapshots s ON s.hash = site.hash
  WHERE (p.effective_from IS NULL OR p.effective_from <= now())
    AND (p.effective_to IS NULL OR p.effective_to > now())
    AND CASE p.kind
      WHEN 'article' THEN s.data -> 'features' -> 'writing' = 'true'::jsonb
      WHEN 'unfinished' THEN s.data -> 'features' -> 'unfinished' = 'true'::jsonb
      WHEN 'project' THEN s.data -> 'features' -> 'projects' = 'true'::jsonb
      WHEN 'shelf' THEN s.data -> 'features' -> 'shelf' = 'true'::jsonb
      WHEN 'resume' THEN s.data -> 'features' -> 'resume' = 'true'::jsonb
      WHEN 'fact' THEN s.data -> 'features' -> 'chat' = 'true'::jsonb
      WHEN 'page' THEN true
      ELSE false
    END
$$;

CREATE FUNCTION public.search_live_passages(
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
  score real,
  published_on date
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
  WITH usable AS (
    SELECT p.* FROM public.live_passages() p WHERE p.kind <> 'fact'
  )
  (SELECT p.id, p.source_type, p.source_id, p.anchor, p.url, p.title, p.text,
          'fulltext'::text, ts_rank_cd(p.tsv, wq)::real AS s, p.published_on
   FROM usable p, websearch_to_tsquery('english', q) wq
   WHERE q <> '' AND p.tsv @@ wq
   ORDER BY s DESC, p.id LIMIT lim)
  UNION ALL
  (SELECT p.id, p.source_type, p.source_id, p.anchor, p.url, p.title, p.text,
          'fuzzy'::text, greatest(similarity(p.title, q), word_similarity(q, p.text))::real AS s,
          p.published_on
   FROM usable p
   WHERE q <> '' AND (p.title % q OR q <% p.text)
   ORDER BY s DESC, p.id LIMIT lim)
  UNION ALL
  (SELECT p.id, p.source_type, p.source_id, p.anchor, p.url, p.title, p.text,
          'semantic'::text, (1 - (p.embedding <=> p_embedding))::real AS s, p.published_on
   FROM usable p
   WHERE p_embedding IS NOT NULL AND p.embedding IS NOT NULL
   ORDER BY p.embedding <=> p_embedding, p.id LIMIT lim);
END
$$;

CREATE FUNCTION public.chat_live_passages(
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
  score real,
  hash text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  q text := left(btrim(coalesce(p_query, '')), 400);
  lim integer := least(greatest(coalesce(p_limit, 20), 1), 50);
BEGIN
  IF q = '' AND p_embedding IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
  WITH usable AS (
    SELECT p.* FROM public.live_passages() p
  )
  (SELECT p.id, p.source_type, p.source_id, p.anchor, p.url, p.title, p.text,
          'fulltext'::text, ts_rank_cd(p.tsv, wq)::real AS s, p.hash
   FROM usable p, websearch_to_tsquery('english', q) wq
   WHERE q <> '' AND p.tsv @@ wq
   ORDER BY s DESC LIMIT lim)
  UNION ALL
  (SELECT p.id, p.source_type, p.source_id, p.anchor, p.url, p.title, p.text,
          'fuzzy'::text, greatest(similarity(p.title, q), word_similarity(q, p.text))::real AS s,
          p.hash
   FROM usable p
   WHERE q <> '' AND (p.title % q OR q <% p.text)
   ORDER BY s DESC LIMIT lim)
  UNION ALL
  (SELECT p.id, p.source_type, p.source_id, p.anchor, p.url, p.title, p.text,
          'semantic'::text, (1 - (p.embedding <=> p_embedding))::real AS s, p.hash
   FROM usable p
   WHERE p_embedding IS NOT NULL AND p.embedding IS NOT NULL
   ORDER BY p.embedding <=> p_embedding LIMIT lim);
END
$$;

REVOKE EXECUTE ON FUNCTION
  public.live_passages(), public.search_live_passages(text, extensions.vector, integer),
  public.chat_live_passages(text, extensions.vector, integer)
FROM PUBLIC;

DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format(
        'REVOKE EXECUTE ON FUNCTION public.live_passages(), '
        'public.search_live_passages(text, extensions.vector, integer), '
        'public.chat_live_passages(text, extensions.vector, integer) FROM %I',
        r
      );
    END IF;
  END LOOP;
END
$$;

ALTER TABLE public.snapshot_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.snapshot_passages FORCE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE (embedding, embedding_version) ON public.snapshot_passages TO owner_admin;
GRANT SELECT, UPDATE (embedding, embedding_version) ON public.snapshot_passages TO indexer;
CREATE POLICY owner_admin_select ON public.snapshot_passages FOR SELECT TO owner_admin USING (true);
CREATE POLICY owner_admin_insert ON public.snapshot_passages FOR INSERT TO owner_admin WITH CHECK (true);
CREATE POLICY owner_admin_update ON public.snapshot_passages FOR UPDATE TO owner_admin
  USING (true) WITH CHECK (true);
CREATE POLICY indexer_select ON public.snapshot_passages FOR SELECT TO indexer USING (true);
CREATE POLICY indexer_update ON public.snapshot_passages FOR UPDATE TO indexer
  USING (true) WITH CHECK (true);

GRANT EXECUTE ON FUNCTION
  public.search_live_passages(text, extensions.vector, integer),
  public.chat_live_passages(text, extensions.vector, integer)
TO web_reader;
