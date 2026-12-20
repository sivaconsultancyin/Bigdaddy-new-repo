-- Cricket Admin Upcoming is a live provider feed, not a hand-maintained schedule.
-- Remove the previously seeded January 2027 fixture list. Only the configured API importer
-- (source_name = blacff07/cricket-api) may populate this table for the Upcoming feed.
DELETE FROM public.cricket_fixtures
WHERE source_name IS DISTINCT FROM 'blacff07/cricket-api';
