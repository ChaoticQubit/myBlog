ALTER TABLE public.resume_pdfs
  ADD COLUMN pages integer,
  ADD COLUMN sanitized boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT resume_pdfs_pages_check CHECK (pages IS NULL OR pages BETWEEN 1 AND 200),
  ADD CONSTRAINT resume_pdfs_sanitized_check CHECK (NOT sanitized OR pages IS NOT NULL);
