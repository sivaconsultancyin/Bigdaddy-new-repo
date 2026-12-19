ALTER TABLE public.cricket_matches
  ADD COLUMN IF NOT EXISTS innings_scores JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.cricket_provider_live_scores
  ADD COLUMN IF NOT EXISTS innings_scores JSONB NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'cricket_matches_innings_scores_is_array'
      AND conrelid = 'public.cricket_matches'::regclass
  ) THEN
    ALTER TABLE public.cricket_matches
      ADD CONSTRAINT cricket_matches_innings_scores_is_array
      CHECK (jsonb_typeof(innings_scores) = 'array');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'cricket_provider_live_scores_innings_scores_is_array'
      AND conrelid = 'public.cricket_provider_live_scores'::regclass
  ) THEN
    ALTER TABLE public.cricket_provider_live_scores
      ADD CONSTRAINT cricket_provider_live_scores_innings_scores_is_array
      CHECK (jsonb_typeof(innings_scores) = 'array');
  END IF;
END $$;

GRANT SELECT, INSERT, UPDATE ON public.cricket_matches TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.cricket_provider_live_scores TO service_role;
