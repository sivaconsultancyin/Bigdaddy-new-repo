CREATE OR REPLACE FUNCTION public.cricket_place_virtual_token_bet(p_match_id text, p_user_id text, p_selection text, p_side text, p_stake numeric, p_idempotency_key text, p_market_type text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  m public.cricket_betting_markets%ROWTYPE;
  v_match public.cricket_matches%ROWTYPE;
  v_bet public.cricket_virtual_bets%ROWTYPE;
  v_player public.wallets%ROWTYPE;
  r JSONB;
  v_prefix TEXT;
  v_back_a NUMERIC;
  v_lay_a NUMERIC;
  v_back_b NUMERIC;
  v_lay_b NUMERIC;
  v_open BOOLEAN;
  v_odds_a NUMERIC;
  v_odds_b NUMERIC;
BEGIN
  IF p_market_type NOT IN ('MATCH_ODDS','BOOKMAKER','TOSS','FANCY_6_OVERS','FANCY_10_OVERS','FANCY_15_OVERS','FANCY_20_OVERS') THEN
    RAISE EXCEPTION 'INVALID_OR_MISSING_CRICKET_MARKET_TYPE';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('CRICKET_BET:'||p_idempotency_key,0));

  SELECT * INTO v_match
  FROM public.cricket_matches
  WHERE id=p_match_id
  FOR UPDATE;
  IF NOT FOUND OR v_match.status NOT IN ('SCHEDULED','LIVE','INNINGS_BREAK') THEN
    RAISE EXCEPTION 'CRICKET_BETTING_MATCH_NOT_OPEN';
  END IF;

  SELECT * INTO m
  FROM public.cricket_betting_markets
  WHERE match_id=p_match_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;

  -- Idempotent retries return the actual persisted row and never create a second debit.
  SELECT * INTO v_bet
  FROM public.cricket_virtual_bets
  WHERE idempotency_key=p_idempotency_key;
  IF FOUND THEN
    IF v_bet.user_id IS DISTINCT FROM p_user_id
       OR v_bet.match_id IS DISTINCT FROM p_match_id
       OR v_bet.selection IS DISTINCT FROM p_selection
       OR v_bet.bet_side IS DISTINCT FROM p_side
       OR v_bet.stake IS DISTINCT FROM p_stake
       OR v_bet.market_type IS DISTINCT FROM p_market_type THEN
      RAISE EXCEPTION 'CRICKET_IDEMPOTENCY_KEY_REUSED';
    END IF;
    SELECT * INTO v_player FROM public.wallets
    WHERE user_id=p_user_id AND wallet_type='PLAYER';
    RETURN jsonb_build_object('bet',to_jsonb(v_bet),'balance',v_player.balance,'duplicate',true,'marketType',p_market_type);
  END IF;

  IF p_market_type LIKE 'FANCY_%' THEN
    IF p_selection NOT IN ('A','B') OR p_side<>'BACK' THEN
      RAISE EXCEPTION 'INVALID_CRICKET_FANCY_SELECTION';
    END IF;
    v_prefix := CASE p_market_type
      WHEN 'FANCY_6_OVERS' THEN 'fancy_6_'
      WHEN 'FANCY_10_OVERS' THEN 'fancy_10_'
      WHEN 'FANCY_15_OVERS' THEN 'fancy_15_'
      WHEN 'FANCY_20_OVERS' THEN 'fancy_20_'
    END;
    IF NOT COALESCE((to_jsonb(m)->>(v_prefix||'betting_open'))::BOOLEAN,FALSE)
       OR v_match.current_innings > m.fancy_innings THEN
      RAISE EXCEPTION 'CRICKET_BETTING_CLOSED';
    END IF;
    v_odds_a := (to_jsonb(m)->>(v_prefix||'yes_back_odds'))::NUMERIC;
    v_odds_b := (to_jsonb(m)->>(v_prefix||'no_back_odds'))::NUMERIC;
    IF v_odds_a IS NULL OR v_odds_b IS NULL THEN
      RAISE EXCEPTION 'CRICKET_MARKET_ODDS_UNAVAILABLE';
    END IF;
    v_back_a := m.back_odds_a; v_lay_a := m.lay_odds_a;
    v_back_b := m.back_odds_b; v_lay_b := m.lay_odds_b;
    v_open := m.betting_open;
    UPDATE public.cricket_betting_markets
    SET back_odds_a=v_odds_a, lay_odds_a=v_odds_a,
        back_odds_b=v_odds_b, lay_odds_b=v_odds_b, betting_open=TRUE
    WHERE match_id=p_match_id;
  ELSE
    v_prefix := CASE p_market_type WHEN 'MATCH_ODDS' THEN '' WHEN 'BOOKMAKER' THEN 'bookmaker_' WHEN 'TOSS' THEN 'toss_' END;
    v_open := CASE p_market_type
      WHEN 'MATCH_ODDS' THEN m.betting_open
      WHEN 'BOOKMAKER' THEN m.bookmaker_betting_open
      WHEN 'TOSS' THEN m.toss_betting_open
    END;
    IF NOT COALESCE(v_open,FALSE) THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;

    v_back_a := m.back_odds_a; v_lay_a := m.lay_odds_a;
    v_back_b := m.back_odds_b; v_lay_b := m.lay_odds_b;
    v_odds_a := (to_jsonb(m)->>(v_prefix||'back_odds_a'))::NUMERIC;
    v_odds_b := (to_jsonb(m)->>(v_prefix||'back_odds_b'))::NUMERIC;
    IF v_prefix='' THEN
      v_odds_a:=m.back_odds_a; v_odds_b:=m.back_odds_b;
    END IF;
    IF v_odds_a IS NULL OR v_odds_b IS NULL THEN RAISE EXCEPTION 'CRICKET_MARKET_ODDS_UNAVAILABLE'; END IF;

    UPDATE public.cricket_betting_markets
    SET back_odds_a=v_odds_a,
        lay_odds_a=CASE WHEN v_prefix='' THEN m.lay_odds_a ELSE (to_jsonb(m)->>(v_prefix||'lay_odds_a'))::NUMERIC END,
        back_odds_b=v_odds_b,
        lay_odds_b=CASE WHEN v_prefix='' THEN m.lay_odds_b ELSE (to_jsonb(m)->>(v_prefix||'lay_odds_b'))::NUMERIC END,
        betting_open=TRUE
    WHERE match_id=p_match_id;
  END IF;

  r := public.cricket_place_virtual_token_bet(
    p_match_id,p_user_id,p_selection,p_side,p_stake,p_idempotency_key
  );

  UPDATE public.cricket_virtual_bets
  SET market_type=p_market_type
  WHERE id=(r->'bet'->>'id')::UUID
  RETURNING * INTO v_bet;

  -- Restore the shared Match Odds columns so one market cannot overwrite another.
  UPDATE public.cricket_betting_markets
  SET back_odds_a=v_back_a, lay_odds_a=v_lay_a,
      back_odds_b=v_back_b, lay_odds_b=v_lay_b, betting_open=v_open
  WHERE match_id=p_match_id;

  SELECT * INTO v_player FROM public.wallets WHERE user_id=p_user_id AND wallet_type='PLAYER';
  RETURN jsonb_build_object(
    'bet',to_jsonb(v_bet),
    'balance',v_player.balance,
    'duplicate',COALESCE((r->>'duplicate')::BOOLEAN,FALSE),
    'marketType',p_market_type
  );
END
$function$


REVOKE ALL ON FUNCTION public.cricket_place_virtual_token_bet(TEXT,TEXT,TEXT,TEXT,NUMERIC,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_place_virtual_token_bet(TEXT,TEXT,TEXT,TEXT,NUMERIC,TEXT,TEXT) TO service_role;
NOTIFY pgrst,'reload schema';
