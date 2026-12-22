CREATE FUNCTION public.snapshot_hash(p_kind text, p_item_id text, p_data jsonb, p_blobs text[])
RETURNS text
LANGUAGE sql STABLE STRICT
SET search_path = pg_catalog
AS $$
  SELECT encode(sha256(convert_to(jsonb_build_array(
    p_kind,
    p_item_id,
    p_data,
    to_jsonb(ARRAY(SELECT DISTINCT b COLLATE "C" FROM unnest(p_blobs) AS b ORDER BY 1))
  )::text, 'UTF8')), 'hex')
$$;

CREATE TABLE public.snapshots (
  hash text PRIMARY KEY,
  kind text NOT NULL,
  item_id text NOT NULL,
  data jsonb NOT NULL,
  blobs text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT snapshots_hash_item_key UNIQUE (hash, kind, item_id),
  CONSTRAINT snapshots_hash_check CHECK (hash = public.snapshot_hash(kind, item_id, data, blobs)),
  CONSTRAINT snapshots_kind_check CHECK (kind IN (
    'article', 'unfinished', 'project', 'shelf', 'resume', 'resume_pdf', 'profile',
    'contact', 'fact', 'voice', 'asset', 'page', 'site'
  )),
  CONSTRAINT snapshots_item_id_check CHECK (item_id ~ '\S' AND length(item_id) <= 200),
  CONSTRAINT snapshots_data_check CHECK (octet_length(data::text) <= 4194304),
  CONSTRAINT snapshots_blobs_check CHECK (cardinality(blobs) <= 1000)
);

CREATE TABLE public.releases (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  state text NOT NULL DEFAULT 'scheduled',
  run_at timestamptz NOT NULL DEFAULT now(),
  applied_at timestamptz,
  applied_order bigint UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  failure text,
  CONSTRAINT releases_state_check CHECK (state IN ('scheduled', 'applied', 'cancelled', 'failed')),
  CONSTRAINT releases_applied_check CHECK ((state = 'applied') = (applied_at IS NOT NULL)),
  CONSTRAINT releases_applied_order_check CHECK ((state = 'applied') = (applied_order IS NOT NULL)),
  CONSTRAINT releases_failure_check CHECK (
    (state = 'failed') = (failure IS NOT NULL) AND length(failure) <= 2000
  )
);

CREATE TABLE public.live_items (
  kind text NOT NULL,
  item_id text NOT NULL,
  hash text NOT NULL,
  release_id bigint NOT NULL REFERENCES public.releases (id),
  PRIMARY KEY (kind, item_id),
  CONSTRAINT live_items_snapshot_fkey FOREIGN KEY (hash, kind, item_id)
    REFERENCES public.snapshots (hash, kind, item_id)
);

CREATE TABLE public.release_items (
  release_id bigint NOT NULL REFERENCES public.releases (id),
  kind text NOT NULL,
  item_id text NOT NULL,
  before_hash text,
  after_hash text,
  PRIMARY KEY (release_id, kind, item_id),
  CONSTRAINT release_items_change_check CHECK (before_hash IS DISTINCT FROM after_hash),
  CONSTRAINT release_items_before_fkey FOREIGN KEY (before_hash, kind, item_id)
    REFERENCES public.snapshots (hash, kind, item_id),
  CONSTRAINT release_items_after_fkey FOREIGN KEY (after_hash, kind, item_id)
    REFERENCES public.snapshots (hash, kind, item_id)
);

CREATE FUNCTION public.snapshot_put(
  p_kind text,
  p_item_id text,
  p_data jsonb,
  p_blobs text[] DEFAULT '{}'
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  wanted text[];
  found_count integer;
  result text;
BEGIN
  IF p_kind IS NULL OR p_item_id IS NULL OR p_data IS NULL OR p_blobs IS NULL THEN
    RAISE EXCEPTION 'snapshot_put takes no null argument' USING ERRCODE = 'not_null_violation';
  END IF;
  wanted := ARRAY(SELECT DISTINCT b COLLATE "C" FROM unnest(p_blobs) AS b ORDER BY 1);
  PERFORM FROM public.blobs b WHERE b.hash = ANY (wanted) FOR KEY SHARE;
  GET DIAGNOSTICS found_count = ROW_COUNT;
  IF found_count <> cardinality(wanted) THEN
    RAISE EXCEPTION 'snapshot lists a blob that is not stored' USING ERRCODE = 'foreign_key_violation';
  END IF;
  result := public.snapshot_hash(p_kind, p_item_id, p_data, wanted);
  INSERT INTO public.snapshots (hash, kind, item_id, data, blobs)
  VALUES (result, p_kind, p_item_id, p_data, wanted)
  ON CONFLICT DO NOTHING;
  RETURN result;
END
$$;

CREATE FUNCTION public.apply_release(p_id bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  stale record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('public.apply_release', 0));
  PERFORM FROM public.releases r WHERE r.id = p_id AND r.state = 'scheduled' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'release % is not scheduled', p_id USING ERRCODE = 'RL002';
  END IF;

  SELECT i.kind, i.item_id INTO stale
  FROM public.release_items i
  LEFT JOIN public.live_items l ON l.kind = i.kind AND l.item_id = i.item_id
  WHERE i.release_id = p_id AND l.hash IS DISTINCT FROM i.before_hash
  ORDER BY i.kind, i.item_id
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'release %: % % changed since it was prepared', p_id, stale.kind, stale.item_id
      USING ERRCODE = 'RL001';
  END IF;

  DELETE FROM public.live_items l USING public.release_items i
  WHERE i.release_id = p_id AND i.after_hash IS NULL AND l.kind = i.kind AND l.item_id = i.item_id;

  INSERT INTO public.live_items (kind, item_id, hash, release_id)
  SELECT i.kind, i.item_id, i.after_hash, i.release_id
  FROM public.release_items i
  WHERE i.release_id = p_id AND i.after_hash IS NOT NULL
  ON CONFLICT (kind, item_id) DO UPDATE SET hash = excluded.hash, release_id = excluded.release_id;

  ASSERT NOT EXISTS (
    SELECT FROM public.release_items i
    LEFT JOIN public.live_items l ON l.kind = i.kind AND l.item_id = i.item_id
    WHERE i.release_id = p_id AND l.hash IS DISTINCT FROM i.after_hash
  ), 'live_items does not match the applied release';

  UPDATE public.releases
  SET state = 'applied',
    applied_at = now(),
    applied_order = (SELECT coalesce(max(r.applied_order), 0) + 1 FROM public.releases r)
  WHERE id = p_id;
END
$$;

CREATE FUNCTION public.cancel_release(p_id bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  UPDATE public.releases SET state = 'cancelled' WHERE id = p_id AND state = 'scheduled';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'release % is not scheduled', p_id USING ERRCODE = 'RL002';
  END IF;
END
$$;

CREATE FUNCTION public.snapshots_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'snapshots are immutable' USING ERRCODE = 'RL003';
END
$$;

CREATE FUNCTION public.release_items_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  PERFORM FROM public.releases r WHERE r.id = NEW.release_id AND r.state = 'scheduled' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'release % is not scheduled', NEW.release_id USING ERRCODE = 'RL002';
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION public.blobs_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.hash = OLD.hash THEN
    RETURN NULL;
  END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'a blob is removed only under read committed' USING ERRCODE = 'RL005';
  END IF;
  IF EXISTS (SELECT FROM public.snapshots s WHERE OLD.hash = ANY (s.blobs)) THEN
    RAISE EXCEPTION 'blob % is listed by a snapshot', OLD.hash USING ERRCODE = 'RL004';
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER snapshots_immutable BEFORE UPDATE OR DELETE ON public.snapshots
  FOR EACH ROW EXECUTE FUNCTION public.snapshots_guard();
CREATE TRIGGER snapshots_no_truncate BEFORE TRUNCATE ON public.snapshots
  FOR EACH STATEMENT EXECUTE FUNCTION public.snapshots_guard();
CREATE TRIGGER release_items_scheduled BEFORE INSERT ON public.release_items
  FOR EACH ROW EXECUTE FUNCTION public.release_items_guard();
CREATE TRIGGER blobs_listed AFTER DELETE OR UPDATE OF hash ON public.blobs
  FOR EACH ROW EXECUTE FUNCTION public.blobs_guard();

CREATE VIEW public.public_items WITH (security_barrier = true) AS
SELECT l.kind, l.item_id, l.hash, s.data
FROM public.live_items l
JOIN public.snapshots s ON s.hash = l.hash;

CREATE VIEW public.public_blobs WITH (security_barrier = true) AS
SELECT b.hash, b.mime, b.bytes
FROM public.blobs b
WHERE EXISTS (
  SELECT FROM public.live_items l
  JOIN public.snapshots s ON s.hash = l.hash
  WHERE b.hash = ANY (s.blobs)
);

CREATE VIEW public.public_release WITH (security_barrier = true) AS
SELECT r.id
FROM public.releases r
WHERE r.state = 'applied'
ORDER BY r.applied_order DESC
LIMIT 1;

REVOKE EXECUTE ON FUNCTION
  public.snapshot_hash(text, text, jsonb, text[]), public.snapshot_put(text, text, jsonb, text[]),
  public.apply_release(bigint), public.cancel_release(bigint), public.snapshots_guard(),
  public.release_items_guard(), public.blobs_guard()
FROM PUBLIC;

DO $$
DECLARE
  r text;
  t text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format(
        'REVOKE EXECUTE ON FUNCTION public.snapshot_hash(text, text, jsonb, text[]), '
        'public.snapshot_put(text, text, jsonb, text[]), public.apply_release(bigint), '
        'public.cancel_release(bigint), public.snapshots_guard(), '
        'public.release_items_guard(), public.blobs_guard() FROM %I',
        r
      );
    END IF;
  END LOOP;

  FOREACH t IN ARRAY ARRAY['snapshots', 'releases', 'live_items', 'release_items'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('GRANT SELECT ON public.%I TO owner_admin', t);
    EXECUTE format('CREATE POLICY owner_admin_select ON public.%I FOR SELECT TO owner_admin USING (true)', t);
  END LOOP;
END
$$;

GRANT INSERT (run_at) ON public.releases TO owner_admin;
GRANT INSERT ON public.release_items TO owner_admin;
CREATE POLICY owner_admin_insert ON public.releases FOR INSERT TO owner_admin WITH CHECK (true);
CREATE POLICY owner_admin_insert ON public.release_items FOR INSERT TO owner_admin WITH CHECK (true);

GRANT SELECT ON public.public_items, public.public_blobs, public.public_release
TO web_reader, owner_admin;

GRANT EXECUTE ON FUNCTION
  public.snapshot_hash(text, text, jsonb, text[]), public.snapshot_put(text, text, jsonb, text[]),
  public.apply_release(bigint), public.cancel_release(bigint)
TO owner_admin;
