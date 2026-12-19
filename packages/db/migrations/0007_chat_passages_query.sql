CREATE FUNCTION public.chat_passages_query(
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
  generation integer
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
    SELECT p.*
    FROM public.search_passages p
    WHERE p.valid AND (
      (p.audience = 'public' AND p.source_type <> 'fact')
      OR (p.audience = 'chat' AND p.source_type = 'fact' AND EXISTS (
        SELECT 1 FROM public.public_persona_facts f
        WHERE f.id::text = p.source_id AND f.generation = p.generation
      ))
    )
  )
  (SELECT p.id, p.source_type, p.source_id, p.anchor, p.url, p.title, p.text,
          'fulltext'::text, ts_rank_cd(p.tsv, wq)::real AS s, p.generation
   FROM usable p, websearch_to_tsquery('english', q) wq
   WHERE q <> '' AND p.tsv @@ wq
   ORDER BY s DESC LIMIT lim)
  UNION ALL
  (SELECT p.id, p.source_type, p.source_id, p.anchor, p.url, p.title, p.text,
          'fuzzy'::text, greatest(similarity(p.title, q), word_similarity(q, p.text))::real AS s,
          p.generation
   FROM usable p
   WHERE q <> '' AND (p.title % q OR q <% p.text)
   ORDER BY s DESC LIMIT lim)
  UNION ALL
  (SELECT p.id, p.source_type, p.source_id, p.anchor, p.url, p.title, p.text,
          'semantic'::text, (1 - (p.embedding <=> p_embedding))::real AS s, p.generation
   FROM usable p
   WHERE p_embedding IS NOT NULL AND p.embedding IS NOT NULL
   ORDER BY p.embedding <=> p_embedding LIMIT lim);
END
$$;

GRANT EXECUTE ON FUNCTION public.chat_passages_query(text, extensions.vector, integer) TO web_reader;
