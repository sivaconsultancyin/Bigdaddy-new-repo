-- Cricket Admin Upcoming is a live provider feed, not a hand-maintained schedule.
-- Remove the previously seeded January 2027 fixture list. Only the configured API importer
-- (source_name = blacff07/cricket-api) may populate this table for the Upcoming feed.
-- Provider formats evolve; do not reject valid formats such as LEAGUE or HUNDRED_BALL.
ALTER TABLE public.cricket_fixtures DROP CONSTRAINT IF EXISTS cricket_fixtures_format_check;

DELETE FROM public.cricket_fixtures
WHERE source_name IS DISTINCT FROM 'blacff07/cricket-api';
