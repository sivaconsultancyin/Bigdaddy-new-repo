-- Correct strike rotation and wicket replacement for manual cricket scoring.
-- The first delivery's striker is initialized from p_batter; set the non-striker
-- on the match before starting the innings through the Owner scoring panel.
CREATE OR REPLACE FUNCTION public.cricket_record_delivery(
 p_match_id TEXT,p_actor_id TEXT,p_batter TEXT,p_bowler TEXT,
 p_batter_runs INTEGER,p_extras INTEGER,p_extra_type TEXT,
 p_is_wicket BOOLEAN,p_wicket_type TEXT,p_new_batter TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY INVOKER SET search_path=public AS $$
DECLARE
 m public.cricket_matches%ROWTYPE;
 legal BOOLEAN;
 next_ball INTEGER;
 delivery_id BIGINT;
 total INTEGER;
 next_striker TEXT;
 next_non_striker TEXT;
 batting_xi JSONB;
BEGIN
 IF p_batter_runs NOT BETWEEN 0 AND 6 OR p_extras NOT BETWEEN 0 AND 10
   OR p_extra_type NOT IN ('NONE','WIDE','NO_BALL','BYE','LEG_BYE','PENALTY')
   OR length(trim(p_batter))=0 OR length(trim(p_bowler))=0 THEN
   RAISE EXCEPTION 'INVALID_DELIVERY_INPUT';
 END IF;
 SELECT * INTO m FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;
 IF m.status<>'LIVE' THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_LIVE'; END IF;
 IF m.wickets>=10 THEN RAISE EXCEPTION 'CRICKET_INNINGS_ALL_OUT'; END IF;
 IF m.legal_balls>=m.overs_limit*6 THEN RAISE EXCEPTION 'CRICKET_INNINGS_OVERS_COMPLETED'; END IF;
 IF (p_extra_type='NONE' AND p_extras<>0)
   OR (p_extra_type='WIDE' AND (p_extras<1 OR p_batter_runs<>0))
   OR (p_extra_type='NO_BALL' AND p_extras<1)
   OR (p_extra_type IN ('BYE','LEG_BYE','PENALTY') AND p_batter_runs<>0)
   OR (p_is_wicket AND (COALESCE(trim(p_wicket_type),'')='' OR COALESCE(trim(p_new_batter),'')=''))
   OR (NOT p_is_wicket AND COALESCE(trim(p_new_batter),'')<>'') THEN
   RAISE EXCEPTION 'INVALID_EXTRAS_OR_WICKET_COMBINATION';
 END IF;
 IF m.striker IS NOT NULL AND m.striker<>'' AND m.striker<>trim(p_batter) THEN
   RAISE EXCEPTION 'CRICKET_STRIKER_MISMATCH';
 END IF;
 legal:=p_extra_type NOT IN ('WIDE','NO_BALL');
 total:=p_batter_runs+p_extras;
 next_ball:=m.legal_balls+CASE WHEN legal THEN 1 ELSE 0 END;
 next_striker:=COALESCE(NULLIF(m.striker,''),trim(p_batter));
 next_non_striker:=NULLIF(m.non_striker,'');
 IF next_non_striker IS NOT NULL AND (total%2=1) THEN
   next_striker:=next_non_striker;
   next_non_striker:=COALESCE(NULLIF(m.striker,''),trim(p_batter));
 END IF;
 IF next_non_striker IS NOT NULL AND legal AND next_ball%6=0 THEN
   -- Change ends after the completed over.
   DECLARE temp_player TEXT;
   BEGIN
     temp_player:=next_striker;
     next_striker:=next_non_striker;
     next_non_striker:=temp_player;
   END;
 END IF;
 IF p_is_wicket THEN
   batting_xi:=CASE WHEN m.batting_team=m.team_a THEN m.team_a_players
                    WHEN m.batting_team=m.team_b THEN m.team_b_players
                    ELSE '[]'::jsonb END;
   IF jsonb_array_length(COALESCE(batting_xi,'[]'::jsonb))>0
      AND NOT (COALESCE(batting_xi,'[]'::jsonb) ? trim(p_new_batter)) THEN
     RAISE EXCEPTION 'CRICKET_REPLACEMENT_BATTER_NOT_IN_PLAYING_XI';
   END IF;
   -- Wicket input represents the striker being dismissed.
   next_striker:=trim(p_new_batter);
 END IF;
 INSERT INTO public.cricket_deliveries(
   match_id,innings,over_number,ball_in_over,batter,bowler,batter_runs,extras,
   extra_type,is_wicket,wicket_type,total_runs,legal_ball,created_by
 ) VALUES(
   m.id,m.current_innings,m.legal_balls/6,m.legal_balls%6+1,trim(p_batter),trim(p_bowler),
   p_batter_runs,p_extras,p_extra_type,p_is_wicket,
   NULLIF(trim(COALESCE(p_wicket_type,'')),''),total,legal,p_actor_id
 ) RETURNING id INTO delivery_id;
 UPDATE public.cricket_matches SET
   runs=runs+total,
   wickets=wickets+CASE WHEN p_is_wicket THEN 1 ELSE 0 END,
   legal_balls=next_ball,
   extras=extras+p_extras,
   striker=next_striker,
   non_striker=next_non_striker,
   current_bowler=trim(p_bowler),
   updated_by=p_actor_id,
   updated_at=NOW()
 WHERE id=m.id RETURNING * INTO m;
 RETURN jsonb_build_object('match',to_jsonb(m),'delivery_id',delivery_id);
END;
$$;
REVOKE ALL ON FUNCTION public.cricket_record_delivery(TEXT,TEXT,TEXT,TEXT,INTEGER,INTEGER,TEXT,BOOLEAN,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_record_delivery(TEXT,TEXT,TEXT,TEXT,INTEGER,INTEGER,TEXT,BOOLEAN,TEXT,TEXT) TO service_role;
