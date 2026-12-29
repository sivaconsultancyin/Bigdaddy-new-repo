-- Transaction-safe adapters around the existing Main Wallet escrow RPCs.
-- Temporarily map the selected market odds into the legacy Match Odds columns inside
-- the same transaction; the original values are restored before commit, while the bet
-- permanently stores its market type and exact odds snapshot.
ALTER TABLE public.cricket_virtual_bets
  ADD COLUMN IF NOT EXISTS market_type TEXT NOT NULL DEFAULT 'MATCH_ODDS';
ALTER TABLE public.cricket_virtual_bets
  DROP CONSTRAINT IF EXISTS cricket_virtual_bets_market_type_check;
ALTER TABLE public.cricket_virtual_bets
  ADD CONSTRAINT cricket_virtual_bets_market_type_check
  CHECK (market_type IN ('MATCH_ODDS','BOOKMAKER','TOSS'));
ALTER TABLE public.cricket_virtual_bets
  DROP CONSTRAINT IF EXISTS cricket_virtual_bets_status_check;
ALTER TABLE public.cricket_virtual_bets
  ADD CONSTRAINT cricket_virtual_bets_status_check
  CHECK (status IN ('OPEN','WON','LOST','REFUNDED','PENDING_SETTLEMENT'));

CREATE OR REPLACE FUNCTION public.cricket_place_virtual_token_bet(
 p_match_id TEXT,p_user_id TEXT,p_selection TEXT,p_side TEXT,p_stake NUMERIC,p_idempotency_key TEXT,p_market_type TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
 m public.cricket_betting_markets%ROWTYPE; r JSONB; bet_id UUID;
BEGIN
 IF p_market_type NOT IN ('MATCH_ODDS','BOOKMAKER','TOSS') THEN RAISE EXCEPTION 'INVALID_CRICKET_MARKET_TYPE'; END IF;
 SELECT * INTO m FROM public.cricket_betting_markets WHERE match_id=p_match_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
 IF p_market_type='BOOKMAKER' THEN
  IF NOT m.bookmaker_betting_open THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
  UPDATE public.cricket_betting_markets SET back_odds_a=bookmaker_back_odds_a,lay_odds_a=bookmaker_lay_odds_a,
   back_odds_b=bookmaker_back_odds_b,lay_odds_b=bookmaker_lay_odds_b,betting_open=TRUE WHERE match_id=p_match_id;
 ELSIF p_market_type='TOSS' THEN
  IF NOT m.toss_betting_open THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
  UPDATE public.cricket_betting_markets SET back_odds_a=toss_back_odds_a,lay_odds_a=toss_lay_odds_a,
   back_odds_b=toss_back_odds_b,lay_odds_b=toss_lay_odds_b,betting_open=TRUE WHERE match_id=p_match_id;
 ELSE
  IF NOT m.betting_open THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
 END IF;
 r:=public.cricket_place_virtual_token_bet(p_match_id,p_user_id,p_selection,p_side,p_stake,p_idempotency_key);
 IF COALESCE((r->>'duplicate')::BOOLEAN,FALSE) AND COALESCE(r->'bet'->>'market_type','MATCH_ODDS')<>p_market_type THEN
  RAISE EXCEPTION 'CRICKET_IDEMPOTENCY_KEY_REUSED';
 END IF;
 bet_id:=(r->'bet'->>'id')::UUID;
 UPDATE public.cricket_virtual_bets SET market_type=p_market_type WHERE id=bet_id;
 UPDATE public.cricket_betting_markets SET
  back_odds_a=m.back_odds_a,lay_odds_a=m.lay_odds_a,back_odds_b=m.back_odds_b,lay_odds_b=m.lay_odds_b,
  betting_open=m.betting_open WHERE match_id=p_match_id;
 RETURN r||jsonb_build_object('marketType',p_market_type);
END $$;

CREATE OR REPLACE FUNCTION public.cricket_settle_virtual_token_bets(
 p_match_id TEXT,p_market_type TEXT,p_outcome TEXT,p_actor_id TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
 m public.cricket_betting_markets%ROWTYPE; match_row public.cricket_matches%ROWTYPE; r JSONB;
BEGIN
 IF p_market_type NOT IN ('MATCH_ODDS','BOOKMAKER','TOSS') OR p_outcome NOT IN ('A','B','VOID') THEN
  RAISE EXCEPTION 'INVALID_CRICKET_BET_OUTCOME';
 END IF;
 SELECT * INTO match_row FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;
 IF match_row.status NOT IN ('COMPLETED','ABANDONED') THEN RAISE EXCEPTION 'CRICKET_MATCH_MUST_BE_COMPLETED_OR_ABANDONED'; END IF;
 IF p_market_type='TOSS' AND p_outcome<>'VOID' THEN
  IF match_row.toss_winner IS NULL THEN RAISE EXCEPTION 'CRICKET_TOSS_NOT_RECORDED'; END IF;
  IF p_outcome<>(CASE WHEN match_row.toss_winner=match_row.team_a THEN 'A' ELSE 'B' END) THEN
   RAISE EXCEPTION 'TOSS_OUTCOME_MUST_MATCH_RECORDED_TOSS';
  END IF;
 END IF;
 SELECT * INTO m FROM public.cricket_betting_markets WHERE match_id=p_match_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MARKET_NOT_FOUND'; END IF;
 -- The original settlement RPC handles all wallet transfers atomically. Hide other markets'
 -- OPEN bets for this transaction so only the requested market is settled.
 UPDATE public.cricket_virtual_bets SET status='PENDING_SETTLEMENT'
  WHERE match_id=p_match_id AND status='OPEN' AND market_type<>p_market_type;
 r:=public.cricket_settle_virtual_token_bets(p_match_id,p_outcome,p_actor_id);
 UPDATE public.cricket_virtual_bets SET status='OPEN'
  WHERE match_id=p_match_id AND status='PENDING_SETTLEMENT';
 UPDATE public.cricket_betting_markets SET
  betting_open=CASE WHEN p_market_type='MATCH_ODDS' THEN FALSE ELSE m.betting_open END,
  bookmaker_betting_open=CASE WHEN p_market_type='BOOKMAKER' THEN FALSE ELSE m.bookmaker_betting_open END,
  toss_betting_open=CASE WHEN p_market_type='TOSS' THEN FALSE ELSE m.toss_betting_open END,
  updated_by=p_actor_id,updated_at=NOW()
 WHERE match_id=p_match_id;
 RETURN r||jsonb_build_object('marketType',p_market_type);
END $$;

REVOKE ALL ON FUNCTION public.cricket_place_virtual_token_bet(TEXT,TEXT,TEXT,TEXT,NUMERIC,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.cricket_settle_virtual_token_bets(TEXT,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_place_virtual_token_bet(TEXT,TEXT,TEXT,TEXT,NUMERIC,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.cricket_settle_virtual_token_bets(TEXT,TEXT,TEXT,TEXT) TO service_role;
NOTIFY pgrst,'reload schema';
