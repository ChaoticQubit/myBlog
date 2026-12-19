ALTER TABLE public.media_entries ADD COLUMN position integer NOT NULL DEFAULT 0;
ALTER TABLE public.media_entries
  ADD CONSTRAINT media_entries_position_check CHECK (position BETWEEN 0 AND 9999);

CREATE OR REPLACE VIEW public.public_media WITH (security_barrier = true) AS
SELECT m.id, m.kind, m.title, m.creator, m.url, m.note, m.started_on, m.finished_on, m.position
FROM public.media_entries m
WHERE NOT m.private
ORDER BY m.position, m.started_on DESC NULLS LAST, m.id DESC;
