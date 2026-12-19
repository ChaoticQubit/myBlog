-- NOSUPERUSER is applied only to a role that is a superuser, because only a superuser may send it.
-- Postgres cannot revoke a role's right to change its own password or its own ALTER ROLE ... SET
-- values. scripts/db.ts migrate re-applies every statement below on each run and resets local
-- passwords, and prod passwords only with --set-passwords, so a self-set value does not last.

DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['web_reader', 'indexer', 'owner_admin'] LOOP
    IF (SELECT rolsuper FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('ALTER ROLE %I NOSUPERUSER', r);
    END IF;
  END LOOP;
END
$$;

ALTER ROLE web_reader NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
ALTER ROLE indexer NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
ALTER ROLE owner_admin NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;

ALTER ROLE web_reader CONNECTION LIMIT 20;
ALTER ROLE web_reader SET statement_timeout = '8s';
ALTER ROLE web_reader SET idle_in_transaction_session_timeout = '10s';
ALTER ROLE web_reader SET lock_timeout = '2s';
ALTER ROLE web_reader SET work_mem = '8MB';

ALTER ROLE indexer CONNECTION LIMIT 4;
ALTER ROLE indexer SET statement_timeout = '60s';
ALTER ROLE indexer SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE indexer SET lock_timeout = '5s';
ALTER ROLE indexer SET work_mem = '32MB';

DO $$
BEGIN
  BEGIN
    ALTER ROLE web_reader SET temp_file_limit = '64MB';
    ALTER ROLE indexer SET temp_file_limit = '512MB';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'temp_file_limit needs a superuser; the role has no TEMPORARY privilege instead';
  END;
END
$$;

DO $$
BEGIN
  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
END
$$;

ALTER TABLE public.search_passages
  ADD CONSTRAINT search_passages_no_public_fact_check
  CHECK (source_type <> 'fact' OR audience <> 'public');
