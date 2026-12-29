-- Test matches can progress through four innings. The earlier match setup
-- migration constrained current_innings to 1..2, which rejects provider Test
-- score updates for innings three and four.
ALTER TABLE public.cricket_matches
  DROP CONSTRAINT IF EXISTS cricket_matches_current_innings_check;

ALTER TABLE public.cricket_matches
  ADD CONSTRAINT cricket_matches_current_innings_check
  CHECK (current_innings BETWEEN 1 AND 4);
