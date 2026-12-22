-- Preserve provider-local scheduled times when publishing fixtures to player matches.
ALTER TABLE public.cricket_matches
  ADD COLUMN IF NOT EXISTS time_zone TEXT;

UPDATE public.cricket_matches AS matches
SET time_zone = fixtures.time_zone
FROM public.cricket_fixtures AS fixtures
WHERE matches.source_name = 'blacff07/cricket-api'
  AND matches.external_match_id IS NOT NULL
  AND fixtures.fixture_key = 'blacff07-' || matches.external_match_id
  AND fixtures.time_zone IS NOT NULL
  AND (matches.time_zone IS NULL OR matches.time_zone = '');
