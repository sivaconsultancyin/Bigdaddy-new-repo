-- Cricket Admin Upcoming is a live provider feed, not a hand-maintained schedule.
-- Remove the previously seeded January 2027 fixture list. Only the configured API importer
-- (source_name = blacff07/cricket-api) may populate this table for the Upcoming feed.
-- Provider formats evolve; do not reject valid formats such as LEAGUE or HUNDRED_BALL.
ALTER TABLE public.cricket_fixtures DROP CONSTRAINT IF EXISTS cricket_fixtures_format_check;

DELETE FROM public.cricket_fixtures
WHERE source_name IS DISTINCT FROM 'blacff07/cricket-api';


-- Preserve the provider's exact match ID as the BigDaddy cricket match ID.
-- Namespace it by source to prevent collisions with other cricket providers.
ALTER TABLE public.cricket_matches
  ADD COLUMN IF NOT EXISTS source_name TEXT,
  ADD COLUMN IF NOT EXISTS external_match_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS cricket_matches_provider_external_id_uidx
  ON public.cricket_matches(source_name, external_match_id)
  WHERE source_name IS NOT NULL AND external_match_id IS NOT NULL;
