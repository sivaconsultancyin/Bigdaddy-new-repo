-- Persist only the official terminal cricket result. Live score, over, wicket,
-- delivery, scorecard and innings snapshots remain transient by design.
ALTER TABLE public.cricket_matches
  ADD COLUMN IF NOT EXISTS winner_team TEXT,
  ADD COLUMN IF NOT EXISTS provider_result TEXT,
  ADD COLUMN IF NOT EXISTS final_score JSONB,
  ADD COLUMN IF NOT EXISTS result_confirmed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS cricket_matches_result_confirmed_at_idx
  ON public.cricket_matches (result_confirmed_at)
  WHERE result_confirmed_at IS NOT NULL;

COMMENT ON COLUMN public.cricket_matches.winner_team IS
  'Official provider-confirmed winning team; populated only after a terminal match result.';
COMMENT ON COLUMN public.cricket_matches.provider_result IS
  'Official provider result text, e.g. Team won by N runs/wickets; not a live score snapshot.';
COMMENT ON COLUMN public.cricket_matches.final_score IS
  'Final innings score summary only after official completion. Live scores and ball-by-ball data must never be stored here.';
COMMENT ON COLUMN public.cricket_matches.result_confirmed_at IS
  'Timestamp when the official terminal result was first persisted.';
