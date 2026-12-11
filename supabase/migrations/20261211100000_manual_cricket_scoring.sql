CREATE TABLE IF NOT EXISTS public.cricket_matches (
  id TEXT PRIMARY KEY,
  tournament TEXT NOT NULL DEFAULT '',
  format TEXT NOT NULL CHECK (format IN ('T20','ODI','TEST')),
  team_a TEXT NOT NULL,
  team_b TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'SCHEDULED' CHECK (status IN ('SCHEDULED','LIVE','INNINGS_BREAK','COMPLETED','ABANDONED')),
  current_innings SMALLINT NOT NULL DEFAULT 1 CHECK (current_innings IN (1,2,3,4)),
  runs INTEGER NOT NULL DEFAULT 0 CHECK (runs >= 0),
  wickets SMALLINT NOT NULL DEFAULT 0 CHECK (wickets BETWEEN 0 AND 10),
  legal_balls INTEGER NOT NULL DEFAULT 0 CHECK (legal_balls >= 0),
  extras INTEGER NOT NULL DEFAULT 0 CHECK (extras >= 0),
  target INTEGER,
  result TEXT,
  batting_team TEXT,
  bowling_team TEXT,
  striker TEXT,
  non_striker TEXT,
  current_bowler TEXT,
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_cricket_matches_status_updated ON public.cricket_matches(status, updated_at DESC);
CREATE TABLE IF NOT EXISTS public.cricket_deliveries (
  id BIGSERIAL PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES public.cricket_matches(id) ON DELETE CASCADE,
  innings SMALLINT NOT NULL,
  over_number INTEGER NOT NULL,
  ball_in_over SMALLINT NOT NULL,
  batter TEXT NOT NULL,
  bowler TEXT NOT NULL,
  batter_runs SMALLINT NOT NULL DEFAULT 0 CHECK (batter_runs BETWEEN 0 AND 6),
  extras SMALLINT NOT NULL DEFAULT 0 CHECK (extras BETWEEN 0 AND 10),
  extra_type TEXT NOT NULL DEFAULT 'NONE' CHECK (extra_type IN ('NONE','WIDE','NO_BALL','BYE','LEG_BYE','PENALTY')),
  is_wicket BOOLEAN NOT NULL DEFAULT FALSE,
  wicket_type TEXT,
  total_runs SMALLINT NOT NULL,
  legal_ball BOOLEAN NOT NULL,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_cricket_deliveries_match_innings ON public.cricket_deliveries(match_id, innings, id DESC);
ALTER TABLE public.cricket_matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cricket_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON public.cricket_matches, public.cricket_deliveries FROM anon, authenticated;
GRANT ALL PRIVILEGES ON public.cricket_matches, public.cricket_deliveries TO service_role;

CREATE OR REPLACE FUNCTION public.cricket_record_delivery(
  p_match_id TEXT, p_actor_id TEXT, p_batter TEXT, p_bowler TEXT,
  p_batter_runs INTEGER, p_extras INTEGER, p_extra_type TEXT,
  p_is_wicket BOOLEAN, p_wicket_type TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE m public.cricket_matches%ROWTYPE;
DECLARE legal BOOLEAN;
DECLARE next_ball INTEGER;
DECLARE delivery_id BIGINT;
DECLARE total INTEGER;
BEGIN
  IF p_batter_runs NOT BETWEEN 0 AND 6 OR p_extras NOT BETWEEN 0 AND 10
     OR p_extra_type NOT IN ('NONE','WIDE','NO_BALL','BYE','LEG_BYE','PENALTY')
     OR length(trim(p_batter)) = 0 OR length(trim(p_bowler)) = 0 THEN
    RAISE EXCEPTION 'INVALID_DELIVERY_INPUT';
  END IF;
  SELECT * INTO m FROM public.cricket_matches WHERE id = p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;
  IF m.status <> 'LIVE' THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_LIVE'; END IF;
  IF m.wickets >= 10 THEN RAISE EXCEPTION 'CRICKET_INNINGS_ALL_OUT'; END IF;
  IF (m.format='T20' AND m.legal_balls>=120) OR (m.format='ODI' AND m.legal_balls>=300) THEN
    RAISE EXCEPTION 'CRICKET_INNINGS_OVERS_COMPLETED';
  END IF;
  IF (p_extra_type='NONE' AND p_extras<>0)
     OR (p_extra_type='WIDE' AND (p_extras<1 OR p_batter_runs<>0))
     OR (p_extra_type='NO_BALL' AND p_extras<1)
     OR (p_extra_type IN ('BYE','LEG_BYE','PENALTY') AND p_batter_runs<>0)
     OR (p_is_wicket AND COALESCE(trim(p_wicket_type),'')='') THEN
    RAISE EXCEPTION 'INVALID_EXTRAS_OR_WICKET_COMBINATION';
  END IF;
  legal := p_extra_type NOT IN ('WIDE','NO_BALL');
  total := p_batter_runs + p_extras;
  next_ball := m.legal_balls + CASE WHEN legal THEN 1 ELSE 0 END;
  INSERT INTO public.cricket_deliveries(
    match_id, innings, over_number, ball_in_over, batter, bowler,
    batter_runs, extras, extra_type, is_wicket, wicket_type, total_runs, legal_ball, created_by
  ) VALUES (
    m.id, m.current_innings, (m.legal_balls / 6), (m.legal_balls % 6) + 1,
    trim(p_batter), trim(p_bowler), p_batter_runs, p_extras, p_extra_type,
    p_is_wicket, NULLIF(trim(COALESCE(p_wicket_type,'')),''), total, legal, p_actor_id
  ) RETURNING id INTO delivery_id;
  UPDATE public.cricket_matches SET
    runs = runs + total,
    wickets = wickets + CASE WHEN p_is_wicket THEN 1 ELSE 0 END,
    legal_balls = next_ball,
    extras = extras + p_extras,
    striker = trim(p_batter),
    current_bowler = trim(p_bowler),
    updated_by = p_actor_id,
    updated_at = NOW()
  WHERE id = m.id
  RETURNING * INTO m;
  RETURN jsonb_build_object('match', to_jsonb(m), 'delivery_id', delivery_id);
END;
$$;
REVOKE ALL ON FUNCTION public.cricket_record_delivery(TEXT,TEXT,TEXT,TEXT,INTEGER,INTEGER,TEXT,BOOLEAN,TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_record_delivery(TEXT,TEXT,TEXT,TEXT,INTEGER,INTEGER,TEXT,BOOLEAN,TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.cricket_undo_last_delivery(p_match_id TEXT, p_actor_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE m public.cricket_matches%ROWTYPE;
DECLARE last_delivery public.cricket_deliveries%ROWTYPE;
BEGIN
  SELECT * INTO m FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;
  IF m.status <> 'LIVE' THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_LIVE'; END IF;
  SELECT * INTO last_delivery FROM public.cricket_deliveries
    WHERE match_id=p_match_id AND innings=m.current_innings ORDER BY id DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_NO_DELIVERY_TO_UNDO'; END IF;
  DELETE FROM public.cricket_deliveries WHERE id=last_delivery.id;
  UPDATE public.cricket_matches SET
    runs=COALESCE((SELECT SUM(total_runs) FROM public.cricket_deliveries WHERE match_id=p_match_id AND innings=m.current_innings),0),
    wickets=COALESCE((SELECT COUNT(*) FROM public.cricket_deliveries WHERE match_id=p_match_id AND innings=m.current_innings AND is_wicket),0),
    legal_balls=COALESCE((SELECT COUNT(*) FROM public.cricket_deliveries WHERE match_id=p_match_id AND innings=m.current_innings AND legal_ball),0),
    extras=COALESCE((SELECT SUM(extras) FROM public.cricket_deliveries WHERE match_id=p_match_id AND innings=m.current_innings),0),
    updated_by=p_actor_id, updated_at=NOW()
  WHERE id=p_match_id RETURNING * INTO m;
  RETURN jsonb_build_object('match',to_jsonb(m),'undone_delivery_id',last_delivery.id);
END;
$$;
REVOKE ALL ON FUNCTION public.cricket_undo_last_delivery(TEXT,TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_undo_last_delivery(TEXT,TEXT) TO service_role;
