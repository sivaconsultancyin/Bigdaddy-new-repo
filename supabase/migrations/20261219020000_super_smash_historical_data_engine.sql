-- Super Smash first: source-attributed historical cricket data and a shared live-data archive.
-- Historical imports are explicit, idempotent and provenance-preserving; no website scraper is added.

CREATE TABLE IF NOT EXISTS public.cricket_data_tournaments (
  tournament_code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  governing_body TEXT NOT NULL DEFAULT '',
  official_url TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.cricket_data_seasons (
  season_id TEXT PRIMARY KEY,
  tournament_code TEXT NOT NULL REFERENCES public.cricket_data_tournaments(tournament_code),
  season_label TEXT NOT NULL,
  start_date DATE,
  end_date DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tournament_code, season_label)
);

CREATE TABLE IF NOT EXISTS public.cricket_data_teams (
  team_key TEXT PRIMARY KEY,
  tournament_code TEXT NOT NULL REFERENCES public.cricket_data_tournaments(tournament_code),
  gender TEXT NOT NULL CHECK (gender IN ('MEN','WOMEN','MIXED')),
  team_name TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT 'New Zealand',
  official_url TEXT NOT NULL DEFAULT '',
  UNIQUE (tournament_code, gender, team_name)
);

CREATE TABLE IF NOT EXISTS public.cricket_data_players (
  player_key TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT '',
  gender TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (gender IN ('MEN','WOMEN','MIXED','UNKNOWN')),
  source_url TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.cricket_data_matches (
  match_key TEXT PRIMARY KEY,
  origin_type TEXT NOT NULL CHECK (origin_type IN ('HISTORICAL','LIVE')),
  tournament_code TEXT REFERENCES public.cricket_data_tournaments(tournament_code),
  season_id TEXT REFERENCES public.cricket_data_seasons(season_id),
  category TEXT NOT NULL DEFAULT 'DOMESTIC',
  format TEXT NOT NULL,
  match_date DATE,
  venue TEXT NOT NULL DEFAULT '',
  team_a TEXT NOT NULL,
  team_b TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'COMPLETED',
  winner TEXT,
  result TEXT,
  source_name TEXT NOT NULL DEFAULT '',
  source_url TEXT NOT NULL DEFAULT '',
  source_match_id TEXT,
  raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (source_name, source_match_id, tournament_code, season_id)
);
CREATE INDEX IF NOT EXISTS idx_cricket_data_matches_tournament_date
  ON public.cricket_data_matches(tournament_code, season_id, match_date DESC);
CREATE INDEX IF NOT EXISTS idx_cricket_data_matches_teams
  ON public.cricket_data_matches(team_a, team_b, match_date DESC);

CREATE TABLE IF NOT EXISTS public.cricket_data_innings (
  match_key TEXT NOT NULL REFERENCES public.cricket_data_matches(match_key) ON DELETE CASCADE,
  innings_number SMALLINT NOT NULL CHECK (innings_number BETWEEN 1 AND 4),
  batting_team TEXT NOT NULL,
  bowling_team TEXT NOT NULL DEFAULT '',
  runs INTEGER NOT NULL DEFAULT 0 CHECK (runs >= 0),
  wickets SMALLINT NOT NULL DEFAULT 0 CHECK (wickets BETWEEN 0 AND 10),
  legal_balls INTEGER NOT NULL DEFAULT 0 CHECK (legal_balls >= 0),
  extras INTEGER NOT NULL DEFAULT 0 CHECK (extras >= 0),
  target INTEGER,
  raw_scorecard JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (match_key, innings_number)
);

CREATE TABLE IF NOT EXISTS public.cricket_data_player_match_stats (
  match_key TEXT NOT NULL REFERENCES public.cricket_data_matches(match_key) ON DELETE CASCADE,
  innings_number SMALLINT NOT NULL,
  player_key TEXT NOT NULL REFERENCES public.cricket_data_players(player_key),
  team_name TEXT NOT NULL,
  batting_runs INTEGER,
  balls_faced INTEGER,
  fours INTEGER,
  sixes INTEGER,
  bowling_overs NUMERIC(7,2),
  runs_conceded INTEGER,
  wickets INTEGER,
  maidens INTEGER,
  catches INTEGER,
  run_outs INTEGER,
  raw_stats JSONB NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (match_key, innings_number, player_key),
  FOREIGN KEY (match_key, innings_number)
    REFERENCES public.cricket_data_innings(match_key, innings_number) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.cricket_data_deliveries (
  delivery_key TEXT PRIMARY KEY,
  match_key TEXT NOT NULL REFERENCES public.cricket_data_matches(match_key) ON DELETE CASCADE,
  innings_number SMALLINT NOT NULL,
  over_number INTEGER NOT NULL,
  ball_number SMALLINT NOT NULL,
  batting_team TEXT NOT NULL DEFAULT '',
  batter TEXT NOT NULL DEFAULT '',
  bowler TEXT NOT NULL DEFAULT '',
  batter_runs SMALLINT NOT NULL DEFAULT 0,
  extras SMALLINT NOT NULL DEFAULT 0,
  extra_type TEXT NOT NULL DEFAULT 'NONE',
  total_runs SMALLINT NOT NULL DEFAULT 0,
  is_wicket BOOLEAN NOT NULL DEFAULT FALSE,
  wicket_type TEXT,
  source_name TEXT NOT NULL DEFAULT '',
  source_url TEXT NOT NULL DEFAULT '',
  raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (match_key, innings_number, over_number, ball_number, delivery_key)
);
CREATE INDEX IF NOT EXISTS idx_cricket_data_deliveries_match
  ON public.cricket_data_deliveries(match_key, innings_number, over_number, ball_number);

CREATE TABLE IF NOT EXISTS public.cricket_data_score_snapshots (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  match_key TEXT NOT NULL REFERENCES public.cricket_data_matches(match_key) ON DELETE CASCADE,
  innings_number SMALLINT NOT NULL,
  runs INTEGER NOT NULL,
  wickets SMALLINT NOT NULL,
  legal_balls INTEGER NOT NULL,
  target INTEGER,
  status TEXT NOT NULL,
  snapshot_hash TEXT NOT NULL,
  source_name TEXT NOT NULL DEFAULT '',
  captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (match_key, snapshot_hash)
);
CREATE INDEX IF NOT EXISTS idx_cricket_data_snapshots_match_time
  ON public.cricket_data_score_snapshots(match_key, captured_at DESC);

CREATE TABLE IF NOT EXISTS public.cricket_data_import_batches (
  batch_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_code TEXT NOT NULL REFERENCES public.cricket_data_tournaments(tournament_code),
  season_id TEXT NOT NULL REFERENCES public.cricket_data_seasons(season_id),
  source_name TEXT NOT NULL,
  source_url TEXT NOT NULL,
  import_status TEXT NOT NULL DEFAULT 'RUNNING'
    CHECK (import_status IN ('RUNNING','COMPLETED','PARTIAL','FAILED')),
  requested_by TEXT NOT NULL DEFAULT 'system',
  records_seen INTEGER NOT NULL DEFAULT 0,
  records_imported INTEGER NOT NULL DEFAULT 0,
  records_rejected INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS public.cricket_data_import_records (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  batch_id UUID NOT NULL REFERENCES public.cricket_data_import_batches(batch_id) ON DELETE CASCADE,
  external_match_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  raw_payload JSONB NOT NULL,
  import_status TEXT NOT NULL DEFAULT 'RECEIVED'
    CHECK (import_status IN ('RECEIVED','IMPORTED','REJECTED')),
  match_key TEXT REFERENCES public.cricket_data_matches(match_key),
  error_code TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (batch_id, external_match_id, payload_hash)
);

-- Seed only the competition identity and verified team names. Match records and player statistics
-- are populated from attributable scorecards, not guessed or fabricated.
INSERT INTO public.cricket_data_tournaments(tournament_code,name,governing_body,official_url)
VALUES ('SUPER_SMASH','Super Smash','New Zealand Cricket','https://www.nzc.nz/')
ON CONFLICT (tournament_code) DO UPDATE SET name=EXCLUDED.name,governing_body=EXCLUDED.governing_body,official_url=EXCLUDED.official_url;

INSERT INTO public.cricket_data_seasons(season_id,tournament_code,season_label)
VALUES ('SUPER_SMASH_2026_27','SUPER_SMASH','2026-27')
ON CONFLICT (season_id) DO NOTHING;

INSERT INTO public.cricket_data_teams(team_key,tournament_code,gender,team_name)
VALUES
 ('SS_MEN_AUCKLAND','SUPER_SMASH','MEN','Auckland Aces'),
 ('SS_MEN_NORTHERN','SUPER_SMASH','MEN','Northern Brave'),
 ('SS_MEN_CENTRAL','SUPER_SMASH','MEN','Central Stags'),
 ('SS_MEN_WELLINGTON','SUPER_SMASH','MEN','Wellington Firebirds'),
 ('SS_MEN_CANTERBURY','SUPER_SMASH','MEN','Canterbury Kings'),
 ('SS_MEN_OTAGO','SUPER_SMASH','MEN','Otago Volts'),
 ('SS_WOMEN_AUCKLAND','SUPER_SMASH','WOMEN','Auckland Hearts'),
 ('SS_WOMEN_NORTHERN','SUPER_SMASH','WOMEN','Northern Brave'),
 ('SS_WOMEN_CENTRAL','SUPER_SMASH','WOMEN','Central Hinds'),
 ('SS_WOMEN_WELLINGTON','SUPER_SMASH','WOMEN','Wellington Blaze'),
 ('SS_WOMEN_CANTERBURY','SUPER_SMASH','WOMEN','Canterbury Magicians'),
 ('SS_WOMEN_OTAGO','SUPER_SMASH','WOMEN','Otago Sparks')
ON CONFLICT (team_key) DO UPDATE SET team_name=EXCLUDED.team_name,gender=EXCLUDED.gender;

-- Idempotent historical scorecard importer. Each input record carries its source identity and URL.
CREATE OR REPLACE FUNCTION public.cricket_import_historical_match(
  p_batch_id UUID,
  p_payload JSONB
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE
  b public.cricket_data_import_batches%ROWTYPE;
  ext_id TEXT;
  mkey TEXT;
  innings_row JSONB;
  player_row JSONB;
  delivery_row JSONB;
  innings_no SMALLINT;
  player_name TEXT;
  pkey TEXT;
  imported_players INTEGER := 0;
  imported_deliveries INTEGER := 0;
BEGIN
  SELECT * INTO b FROM public.cricket_data_import_batches WHERE batch_id=p_batch_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_IMPORT_BATCH_NOT_FOUND'; END IF;
  ext_id := NULLIF(trim(p_payload->>'external_match_id'),'');
  IF ext_id IS NULL OR NULLIF(trim(p_payload->>'team_a'),'') IS NULL
     OR NULLIF(trim(p_payload->>'team_b'),'') IS NULL
     OR jsonb_typeof(COALESCE(p_payload->'innings','[]'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_HISTORICAL_MATCH_PAYLOAD';
  END IF;
  IF COALESCE(p_payload->>'format','') NOT IN ('T20','T20I','ODI','LIST_A','FIRST_CLASS','TEST','LEAGUE') THEN
    RAISE EXCEPTION 'INVALID_HISTORICAL_MATCH_FORMAT';
  END IF;

  mkey := 'HIST:' || b.tournament_code || ':' || b.season_id || ':' || ext_id;
  INSERT INTO public.cricket_data_matches(
    match_key,origin_type,tournament_code,season_id,category,format,match_date,venue,
    team_a,team_b,status,winner,result,source_name,source_url,source_match_id,raw_payload
  ) VALUES (
    mkey,'HISTORICAL',b.tournament_code,b.season_id,
    COALESCE(NULLIF(p_payload->>'category',''),'DOMESTIC'),
    p_payload->>'format',NULLIF(p_payload->>'match_date','')::DATE,
    COALESCE(p_payload->>'venue',''),p_payload->>'team_a',p_payload->>'team_b',
    'COMPLETED',NULLIF(p_payload->>'winner',''),NULLIF(p_payload->>'result',''),
    b.source_name,b.source_url,ext_id,p_payload
  )
  ON CONFLICT (match_key) DO UPDATE SET
    match_date=EXCLUDED.match_date,venue=EXCLUDED.venue,team_a=EXCLUDED.team_a,team_b=EXCLUDED.team_b,
    status=EXCLUDED.status,winner=EXCLUDED.winner,result=EXCLUDED.result,source_name=EXCLUDED.source_name,
    source_url=EXCLUDED.source_url,raw_payload=EXCLUDED.raw_payload,updated_at=NOW();

  INSERT INTO public.cricket_data_import_records(batch_id,external_match_id,payload_hash,raw_payload,import_status,match_key)
  VALUES(p_batch_id,ext_id,md5(p_payload::TEXT),p_payload,'IMPORTED',mkey)
  ON CONFLICT(batch_id,external_match_id,payload_hash) DO UPDATE SET import_status='IMPORTED',match_key=EXCLUDED.match_key,error_code=NULL;

  FOR innings_row IN SELECT value FROM jsonb_array_elements(COALESCE(p_payload->'innings','[]'::jsonb))
  LOOP
    innings_no := (innings_row->>'innings_number')::SMALLINT;
    IF innings_no NOT BETWEEN 1 AND 4 OR NULLIF(trim(innings_row->>'batting_team'),'') IS NULL THEN
      RAISE EXCEPTION 'INVALID_HISTORICAL_INNINGS';
    END IF;
    INSERT INTO public.cricket_data_innings(
      match_key,innings_number,batting_team,bowling_team,runs,wickets,legal_balls,extras,target,raw_scorecard
    ) VALUES (
      mkey,innings_no,innings_row->>'batting_team',COALESCE(innings_row->>'bowling_team',''),
      COALESCE((innings_row->>'runs')::INTEGER,0),COALESCE((innings_row->>'wickets')::SMALLINT,0),
      COALESCE((innings_row->>'legal_balls')::INTEGER,0),COALESCE((innings_row->>'extras')::INTEGER,0),
      NULLIF(innings_row->>'target','')::INTEGER,innings_row
    )
    ON CONFLICT(match_key,innings_number) DO UPDATE SET
      batting_team=EXCLUDED.batting_team,bowling_team=EXCLUDED.bowling_team,runs=EXCLUDED.runs,
      wickets=EXCLUDED.wickets,legal_balls=EXCLUDED.legal_balls,extras=EXCLUDED.extras,
      target=EXCLUDED.target,raw_scorecard=EXCLUDED.raw_scorecard,updated_at=NOW();

    FOR player_row IN SELECT value FROM jsonb_array_elements(COALESCE(innings_row->'players','[]'::jsonb))
    LOOP
      player_name := NULLIF(trim(player_row->>'player_name'),'');
      IF player_name IS NULL THEN RAISE EXCEPTION 'HISTORICAL_PLAYER_NAME_REQUIRED'; END IF;
      pkey := lower(regexp_replace(player_name,'[^a-zA-Z0-9]+','-','g'));
      INSERT INTO public.cricket_data_players(player_key,display_name,country,gender,source_url)
      VALUES(pkey,player_name,COALESCE(player_row->>'country',''),COALESCE(player_row->>'gender','UNKNOWN'),b.source_url)
      ON CONFLICT(player_key) DO UPDATE SET display_name=EXCLUDED.display_name,updated_at=NOW();
      INSERT INTO public.cricket_data_player_match_stats(
        match_key,innings_number,player_key,team_name,batting_runs,balls_faced,fours,sixes,
        bowling_overs,runs_conceded,wickets,maidens,catches,run_outs,raw_stats
      ) VALUES (
        mkey,innings_no,pkey,COALESCE(player_row->>'team_name',innings_row->>'batting_team'),
        NULLIF(player_row->>'batting_runs','')::INTEGER,NULLIF(player_row->>'balls_faced','')::INTEGER,
        NULLIF(player_row->>'fours','')::INTEGER,NULLIF(player_row->>'sixes','')::INTEGER,
        NULLIF(player_row->>'bowling_overs','')::NUMERIC,NULLIF(player_row->>'runs_conceded','')::INTEGER,
        NULLIF(player_row->>'wickets','')::INTEGER,NULLIF(player_row->>'maidens','')::INTEGER,
        NULLIF(player_row->>'catches','')::INTEGER,NULLIF(player_row->>'run_outs','')::INTEGER,player_row
      )
      ON CONFLICT(match_key,innings_number,player_key) DO UPDATE SET
        team_name=EXCLUDED.team_name,batting_runs=EXCLUDED.batting_runs,balls_faced=EXCLUDED.balls_faced,
        fours=EXCLUDED.fours,sixes=EXCLUDED.sixes,bowling_overs=EXCLUDED.bowling_overs,
        runs_conceded=EXCLUDED.runs_conceded,wickets=EXCLUDED.wickets,maidens=EXCLUDED.maidens,
        catches=EXCLUDED.catches,run_outs=EXCLUDED.run_outs,raw_stats=EXCLUDED.raw_stats;
      imported_players := imported_players + 1;
    END LOOP;

    FOR delivery_row IN SELECT value FROM jsonb_array_elements(COALESCE(innings_row->'deliveries','[]'::jsonb))
    LOOP
      INSERT INTO public.cricket_data_deliveries(
        delivery_key,match_key,innings_number,over_number,ball_number,batting_team,batter,bowler,
        batter_runs,extras,extra_type,total_runs,is_wicket,wicket_type,source_name,source_url,raw_payload
      ) VALUES (
        'HIST:'||b.tournament_code||':'||b.season_id||':'||ext_id||':'||innings_no||':'||COALESCE(delivery_row->>'delivery_id',md5(delivery_row::TEXT)),
        mkey,innings_no,(delivery_row->>'over_number')::INTEGER,(delivery_row->>'ball_number')::SMALLINT,
        COALESCE(delivery_row->>'batting_team',innings_row->>'batting_team'),
        COALESCE(delivery_row->>'batter',''),COALESCE(delivery_row->>'bowler',''),
        COALESCE((delivery_row->>'batter_runs')::SMALLINT,0),COALESCE((delivery_row->>'extras')::SMALLINT,0),
        COALESCE(delivery_row->>'extra_type','NONE'),COALESCE((delivery_row->>'total_runs')::SMALLINT,0),
        COALESCE((delivery_row->>'is_wicket')::BOOLEAN,FALSE),NULLIF(delivery_row->>'wicket_type',''),
        b.source_name,b.source_url,delivery_row
      ) ON CONFLICT(delivery_key) DO UPDATE SET raw_payload=EXCLUDED.raw_payload;
      imported_deliveries := imported_deliveries + 1;
    END LOOP;
  END LOOP;

  UPDATE public.cricket_data_import_batches
  SET records_seen=records_seen+1,records_imported=records_imported+1,updated_at=NOW()
  WHERE batch_id=p_batch_id;
  RETURN jsonb_build_object('matchKey',mkey,'playersImported',imported_players,'deliveriesImported',imported_deliveries);
END;
$function$;

-- Mirror every live match and every saved delivery into the same historical/live data model.
CREATE OR REPLACE FUNCTION public.cricket_archive_live_match()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE
  mkey TEXT;
  season_key TEXT;
  tournament_key TEXT;
  old_hash TEXT;
  new_hash TEXT;
BEGIN
  mkey := 'LIVE:' || NEW.id;
  tournament_key := CASE WHEN COALESCE(NEW.tournament,'') ILIKE '%super smash%' THEN 'SUPER_SMASH' ELSE NULL END;
  season_key := CASE WHEN COALESCE(NEW.tournament,'') ILIKE '%2026-27%' THEN 'SUPER_SMASH_2026_27' ELSE NULL END;

  INSERT INTO public.cricket_data_matches(
    match_key,origin_type,tournament_code,season_id,category,format,match_date,venue,team_a,team_b,
    status,winner,result,source_name,source_match_id,raw_payload
  ) VALUES (
    mkey,'LIVE',tournament_key,season_key,COALESCE(NEW.match_category,'DOMESTIC'),
    NEW.format,NEW.match_date,COALESCE(NEW.venue,''),NEW.team_a,NEW.team_b,NEW.status,
    NULL,NEW.result,'BIGDADDY_LIVE',NEW.id,to_jsonb(NEW)
  )
  ON CONFLICT(match_key) DO UPDATE SET
    tournament_code=EXCLUDED.tournament_code,season_id=EXCLUDED.season_id,category=EXCLUDED.category,
    format=EXCLUDED.format,match_date=EXCLUDED.match_date,venue=EXCLUDED.venue,
    team_a=EXCLUDED.team_a,team_b=EXCLUDED.team_b,status=EXCLUDED.status,result=EXCLUDED.result,
    raw_payload=EXCLUDED.raw_payload,updated_at=NOW();

  IF TG_OP='UPDATE' AND OLD.current_innings IS DISTINCT FROM NEW.current_innings THEN
    INSERT INTO public.cricket_data_innings(match_key,innings_number,batting_team,bowling_team,runs,wickets,legal_balls,extras,target,raw_scorecard)
    VALUES(mkey,OLD.current_innings,COALESCE(OLD.batting_team,''),COALESCE(OLD.bowling_team,''),OLD.runs,OLD.wickets,OLD.legal_balls,OLD.extras,OLD.target,to_jsonb(OLD))
    ON CONFLICT(match_key,innings_number) DO UPDATE SET
      runs=EXCLUDED.runs,wickets=EXCLUDED.wickets,legal_balls=EXCLUDED.legal_balls,extras=EXCLUDED.extras,
      target=EXCLUDED.target,raw_scorecard=EXCLUDED.raw_scorecard,updated_at=NOW();
  END IF;

  INSERT INTO public.cricket_data_innings(match_key,innings_number,batting_team,bowling_team,runs,wickets,legal_balls,extras,target,raw_scorecard)
  VALUES(mkey,NEW.current_innings,COALESCE(NEW.batting_team,''),COALESCE(NEW.bowling_team,''),NEW.runs,NEW.wickets,NEW.legal_balls,NEW.extras,NEW.target,to_jsonb(NEW))
  ON CONFLICT(match_key,innings_number) DO UPDATE SET
    batting_team=EXCLUDED.batting_team,bowling_team=EXCLUDED.bowling_team,runs=EXCLUDED.runs,
    wickets=EXCLUDED.wickets,legal_balls=EXCLUDED.legal_balls,extras=EXCLUDED.extras,
    target=EXCLUDED.target,raw_scorecard=EXCLUDED.raw_scorecard,updated_at=NOW();

  old_hash := CASE WHEN TG_OP='UPDATE' THEN md5(concat_ws('|',OLD.status,OLD.current_innings,OLD.runs,OLD.wickets,OLD.legal_balls,OLD.extras,OLD.target,OLD.batting_team,OLD.bowling_team)) ELSE '' END;
  new_hash := md5(concat_ws('|',NEW.status,NEW.current_innings,NEW.runs,NEW.wickets,NEW.legal_balls,NEW.extras,NEW.target,NEW.batting_team,NEW.bowling_team));
  IF TG_OP='INSERT' OR old_hash IS DISTINCT FROM new_hash THEN
    INSERT INTO public.cricket_data_score_snapshots(match_key,innings_number,runs,wickets,legal_balls,target,status,snapshot_hash,source_name,payload)
    VALUES(mkey,NEW.current_innings,NEW.runs,NEW.wickets,NEW.legal_balls,NEW.target,NEW.status,new_hash,'BIGDADDY_LIVE',to_jsonb(NEW))
    ON CONFLICT(match_key,snapshot_hash) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_cricket_archive_live_match ON public.cricket_matches;
CREATE TRIGGER trg_cricket_archive_live_match
AFTER INSERT OR UPDATE OF tournament,match_category,format,match_date,venue,team_a,team_b,status,current_innings,runs,wickets,legal_balls,extras,target,result
ON public.cricket_matches FOR EACH ROW EXECUTE FUNCTION public.cricket_archive_live_match();

CREATE OR REPLACE FUNCTION public.cricket_archive_live_delivery()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE batting_team_name TEXT;
BEGIN
  SELECT batting_team INTO batting_team_name FROM public.cricket_data_innings
  WHERE match_key='LIVE:'||NEW.match_id AND innings_number=NEW.innings;
  INSERT INTO public.cricket_data_deliveries(
    delivery_key,match_key,innings_number,over_number,ball_number,batting_team,batter,bowler,
    batter_runs,extras,extra_type,total_runs,is_wicket,wicket_type,source_name,raw_payload,recorded_at
  ) VALUES (
    'LIVE_DELIVERY:'||NEW.id,'LIVE:'||NEW.match_id,NEW.innings,NEW.over_number,NEW.ball_in_over,
    COALESCE(batting_team_name,''),NEW.batter,NEW.bowler,NEW.batter_runs,NEW.extras,NEW.extra_type,
    NEW.total_runs,NEW.is_wicket,NEW.wicket_type,'BIGDADDY_LIVE',to_jsonb(NEW),NEW.created_at
  ) ON CONFLICT(delivery_key) DO NOTHING;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_cricket_archive_live_delivery ON public.cricket_deliveries;
CREATE TRIGGER trg_cricket_archive_live_delivery
AFTER INSERT ON public.cricket_deliveries FOR EACH ROW EXECUTE FUNCTION public.cricket_archive_live_delivery();

ALTER TABLE public.cricket_data_tournaments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cricket_data_seasons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cricket_data_teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cricket_data_players ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cricket_data_matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cricket_data_innings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cricket_data_player_match_stats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cricket_data_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cricket_data_score_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cricket_data_import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cricket_data_import_records ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.cricket_data_tournaments,public.cricket_data_seasons,public.cricket_data_teams,
  public.cricket_data_players,public.cricket_data_matches,public.cricket_data_innings,
  public.cricket_data_player_match_stats,public.cricket_data_deliveries,public.cricket_data_score_snapshots,
  public.cricket_data_import_batches,public.cricket_data_import_records FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.cricket_data_tournaments,public.cricket_data_seasons,
  public.cricket_data_teams,public.cricket_data_players,public.cricket_data_matches,
  public.cricket_data_innings,public.cricket_data_player_match_stats,public.cricket_data_deliveries,
  public.cricket_data_score_snapshots,public.cricket_data_import_batches,public.cricket_data_import_records TO service_role;
GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;
REVOKE ALL ON FUNCTION public.cricket_import_historical_match(UUID,JSONB) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_import_historical_match(UUID,JSONB) TO service_role;
REVOKE ALL ON FUNCTION public.cricket_archive_live_match() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.cricket_archive_live_delivery() FROM PUBLIC,anon,authenticated;
NOTIFY pgrst,'reload schema';


-- External limited-overs fixtures can be stored in the same player-facing schedule table.
-- Keep Test matches excluded by the sync adapter; LEAGUE is a distinct source format.
ALTER TABLE public.cricket_fixtures DROP CONSTRAINT IF EXISTS cricket_fixtures_format_check;
ALTER TABLE public.cricket_fixtures ADD CONSTRAINT cricket_fixtures_format_check
  CHECK (format IN ('TEST','ODI','T20I','T20','FIRST_CLASS','LIST_A','LEAGUE'));


-- Isolated provider live-score cache. It is never written into admin-managed cricket_matches,
-- betting markets, player wallets, or settlement records.
CREATE TABLE IF NOT EXISTS public.cricket_provider_live_scores (
  external_match_id TEXT PRIMARY KEY,
  source_name TEXT NOT NULL,
  source_url TEXT NOT NULL,
  tournament TEXT NOT NULL DEFAULT '',
  format TEXT NOT NULL DEFAULT 'UNKNOWN',
  team_a TEXT NOT NULL,
  team_b TEXT NOT NULL,
  match_date DATE,
  venue TEXT,
  status TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (status IN ('LIVE','COMPLETED','CANCELLED','UNKNOWN')),
  score_text TEXT NOT NULL DEFAULT '',
  runs INTEGER CHECK (runs IS NULL OR runs >= 0),
  wickets SMALLINT CHECK (wickets IS NULL OR wickets BETWEEN 0 AND 10),
  overs TEXT,
  legal_balls INTEGER CHECK (legal_balls IS NULL OR legal_balls >= 0),
  run_rate NUMERIC(8,3),
  target INTEGER,
  current_innings SMALLINT CHECK (current_innings IS NULL OR current_innings BETWEEN 1 AND 4),
  batting_team TEXT,
  bowling_team TEXT,
  scorecard_available BOOLEAN NOT NULL DEFAULT FALSE,
  scorecard_message TEXT,
  scorecard_status TEXT,
  raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_cricket_provider_live_scores_status
  ON public.cricket_provider_live_scores(status,last_synced_at DESC);

CREATE TABLE IF NOT EXISTS public.cricket_provider_live_score_snapshots (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  external_match_id TEXT NOT NULL REFERENCES public.cricket_provider_live_scores(external_match_id) ON DELETE CASCADE,
  score_hash TEXT NOT NULL,
  payload JSONB NOT NULL,
  captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(external_match_id,score_hash)
);
CREATE INDEX IF NOT EXISTS idx_cricket_provider_live_score_snapshots_match_time
  ON public.cricket_provider_live_score_snapshots(external_match_id,captured_at DESC);

ALTER TABLE public.cricket_provider_live_scores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cricket_provider_live_score_snapshots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cricket_provider_live_scores,public.cricket_provider_live_score_snapshots FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.cricket_provider_live_scores,public.cricket_provider_live_score_snapshots TO service_role;
GRANT USAGE,SELECT ON SEQUENCE public.cricket_provider_live_score_snapshots_id_seq TO service_role;
NOTIFY pgrst,'reload schema';
