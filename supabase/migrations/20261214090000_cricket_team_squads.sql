-- Store full match squads separately from the active Playing XI.
ALTER TABLE public.cricket_matches
  ADD COLUMN IF NOT EXISTS team_a_squad JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS team_b_squad JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Preserve existing Playing XI members in the squad for historical matches.
UPDATE public.cricket_matches
SET team_a_squad = CASE WHEN jsonb_array_length(team_a_squad)=0 THEN COALESCE(team_a_players,'[]'::jsonb) ELSE team_a_squad END,
    team_b_squad = CASE WHEN jsonb_array_length(team_b_squad)=0 THEN COALESCE(team_b_players,'[]'::jsonb) ELSE team_b_squad END
WHERE jsonb_array_length(team_a_squad)=0 OR jsonb_array_length(team_b_squad)=0;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='cricket_matches_team_a_squad_array_check') THEN
    ALTER TABLE public.cricket_matches ADD CONSTRAINT cricket_matches_team_a_squad_array_check CHECK (jsonb_typeof(team_a_squad)='array');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='cricket_matches_team_b_squad_array_check') THEN
    ALTER TABLE public.cricket_matches ADD CONSTRAINT cricket_matches_team_b_squad_array_check CHECK (jsonb_typeof(team_b_squad)='array');
  END IF;
END $$;
