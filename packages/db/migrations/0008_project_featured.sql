ALTER TABLE public.projects ADD COLUMN featured boolean NOT NULL DEFAULT false;

CREATE OR REPLACE VIEW public.public_projects WITH (security_barrier = true) AS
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
  r.topics,
  p.featured
FROM public.projects p
LEFT JOIN public.repositories r ON r.id = p.repository_id
WHERE NOT p.hidden
  AND p.withdrawn_at IS NULL
  AND (p.repository_id IS NULL OR r.observed_visibility = 'public');
