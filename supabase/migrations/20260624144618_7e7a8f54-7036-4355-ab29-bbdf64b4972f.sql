-- Deduplicate any existing rows with the same slug, then enforce uniqueness so ensure_market's ON CONFLICT (slug) works.
WITH ranked AS (
  SELECT id, slug, ROW_NUMBER() OVER (PARTITION BY slug ORDER BY created_at NULLS LAST, id) AS rn
  FROM public.markets
  WHERE slug IS NOT NULL
)
DELETE FROM public.markets m USING ranked r WHERE m.id = r.id AND r.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS markets_slug_key ON public.markets (slug);
