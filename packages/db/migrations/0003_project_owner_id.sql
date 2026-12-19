ALTER TABLE public.repositories ADD COLUMN owner_id bigint;
CREATE INDEX repositories_owner_id_idx ON public.repositories (owner_id);
