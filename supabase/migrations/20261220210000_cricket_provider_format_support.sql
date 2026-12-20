-- Accept provider-supplied cricket formats instead of limiting canonical matches
-- to T20/ODI/LEAGUE. Non-limited formats use overs_limit=0.
ALTER TABLE public.cricket_matches
  DROP CONSTRAINT IF EXISTS cricket_matches_format_check,
  DROP CONSTRAINT IF EXISTS cricket_matches_overs_limit_check;

ALTER TABLE public.cricket_matches
  ADD CONSTRAINT cricket_matches_format_check
    CHECK (format ~ '^[A-Z0-9_]{1,40}$'),
  ADD CONSTRAINT cricket_matches_overs_limit_check
    CHECK (
      (format = 'ODI' AND overs_limit = 50)
      OR (format = 'T20' AND overs_limit = 20)
      OR (format = 'LEAGUE' AND overs_limit BETWEEN 1 AND 50)
      OR (format NOT IN ('ODI', 'T20', 'LEAGUE') AND overs_limit = 0)
    );
