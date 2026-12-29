-- Cricket match category, toss result and pre-match workflow.
ALTER TABLE public.cricket_matches
  ADD COLUMN IF NOT EXISTS match_category TEXT NOT NULL DEFAULT 'INTERNATIONAL',
  ADD COLUMN IF NOT EXISTS toss_winner TEXT,
  ADD COLUMN IF NOT EXISTS toss_decision TEXT;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='cricket_matches_match_category_check') THEN
    ALTER TABLE public.cricket_matches ADD CONSTRAINT cricket_matches_match_category_check CHECK (match_category IN ('INTERNATIONAL','DOMESTIC'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='cricket_matches_toss_decision_check') THEN
    ALTER TABLE public.cricket_matches ADD CONSTRAINT cricket_matches_toss_decision_check CHECK (toss_decision IS NULL OR toss_decision IN ('BAT','BOWL'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='cricket_matches_toss_winner_check') THEN
    ALTER TABLE public.cricket_matches ADD CONSTRAINT cricket_matches_toss_winner_check CHECK (toss_winner IS NULL OR toss_winner=team_a OR toss_winner=team_b);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='cricket_matches_toss_pair_check') THEN
    ALTER TABLE public.cricket_matches ADD CONSTRAINT cricket_matches_toss_pair_check CHECK ((toss_winner IS NULL) = (toss_decision IS NULL));
  END IF;
END $$;
