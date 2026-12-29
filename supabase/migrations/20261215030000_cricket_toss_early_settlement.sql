-- Allow Toss market settlement as soon as the toss winner is recorded.
-- Match Odds and Bookmaker remain restricted to completed/abandoned matches.
CREATE OR REPLACE FUNCTION public.cricket_settle_virtual_token_bets_core(
  p_match_id TEXT,
  p_outcome TEXT,
  p_actor_id TEXT,
  p_allow_early_toss BOOLEAN DEFAULT FALSE
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  v_match public.cricket_matches%ROWTYPE;
  v_bet public.cricket_virtual_bets%ROWTYPE;
  v_player public.wallets%ROWTYPE;
  v_escrow public.wallets%ROWTYPE;
  v_treasury public.wallets%ROWTYPE;
  v_now TIMESTAMPTZ:=NOW();
  v_transfer JSONB;
  v_settled INTEGER:=0;
  v_won INTEGER:=0;
  v_lost INTEGER:=0;
  v_refunded INTEGER:=0;
BEGIN
  IF p_outcome NOT IN ('A','B','VOID') THEN RAISE EXCEPTION 'INVALID_CRICKET_BET_OUTCOME'; END IF;
  SELECT * INTO v_match FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;
  IF NOT p_allow_early_toss AND v_match.status NOT IN ('COMPLETED','ABANDONED') THEN
    RAISE EXCEPTION 'CRICKET_MATCH_MUST_BE_COMPLETED_OR_ABANDONED';
  END IF;
  UPDATE public.cricket_betting_markets
    SET betting_open=FALSE,updated_by=p_actor_id,updated_at=v_now
    WHERE match_id=p_match_id;
  SELECT * INTO v_escrow FROM public.wallets WHERE id='wallet-system-escrow' AND wallet_type='ESCROW';
  IF NOT FOUND THEN RAISE EXCEPTION 'BET_ESCROW_WALLET_NOT_FOUND'; END IF;
  SELECT * INTO v_treasury FROM public.wallets WHERE id='wallet-system-treasury' AND wallet_type='TREASURY';
  IF NOT FOUND THEN RAISE EXCEPTION 'TREASURY_WALLET_NOT_FOUND'; END IF;

  FOR v_bet IN
    SELECT * FROM public.cricket_virtual_bets
    WHERE match_id=p_match_id AND status='OPEN'
    ORDER BY id FOR UPDATE
  LOOP
    SELECT * INTO v_player FROM public.wallets
      WHERE user_id=v_bet.user_id AND wallet_type='PLAYER';
    IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_PLAYER_MAIN_WALLET_NOT_FOUND'; END IF;

    IF p_outcome='VOID' THEN
      v_transfer:=public.execute_wallet_transfer(
        'cricket-refund-'||v_bet.id::text,'CRICKET_REFUND_'||v_bet.id::text,'BET_ESCROW_REFUND',
        v_bet.stake,v_escrow.id,v_player.id,
        jsonb_build_object('cricket_match_id',p_match_id,'cricket_bet_id',v_bet.id,'outcome','VOID'),
        v_now,'led-cricket-refund-debit-'||v_bet.id::text,'Cricket void refund from escrow',
        'led-cricket-refund-credit-'||v_bet.id::text,'Cricket void refund to Main Wallet'
      );
      UPDATE public.cricket_virtual_bets SET status='REFUNDED',settled_at=v_now
        WHERE id=v_bet.id AND status='OPEN';
      v_refunded:=v_refunded+1;
    ELSIF v_bet.selection=p_outcome THEN
      v_transfer:=public.execute_wallet_transfer(
        'cricket-win-stake-'||v_bet.id::text,'CRICKET_WIN_STAKE_'||v_bet.id::text,'BET_WIN_STAKE_TREASURY',
        v_bet.stake,v_escrow.id,v_treasury.id,
        jsonb_build_object('cricket_match_id',p_match_id,'cricket_bet_id',v_bet.id,'purpose','winning_stake_collection'),
        v_now,'led-cricket-win-stake-debit-'||v_bet.id::text,'Winning Cricket stake collected',
        'led-cricket-win-stake-credit-'||v_bet.id::text,'Winning Cricket stake to Treasury'
      );
      v_transfer:=public.execute_wallet_transfer(
        'cricket-win-payout-'||v_bet.id::text,'CRICKET_WIN_PAYOUT_'||v_bet.id::text,'BET_WIN_PAYOUT',
        v_bet.potential_return,v_treasury.id,v_player.id,
        jsonb_build_object('cricket_match_id',p_match_id,'cricket_bet_id',v_bet.id,'odds',v_bet.odds),
        v_now,'led-cricket-win-payout-debit-'||v_bet.id::text,'Cricket winning payout from Treasury',
        'led-cricket-win-payout-credit-'||v_bet.id::text,'Cricket winning payout to Main Wallet'
      );
      UPDATE public.cricket_virtual_bets SET status='WON',settled_at=v_now
        WHERE id=v_bet.id AND status='OPEN';
      v_won:=v_won+1;
    ELSE
      v_transfer:=public.execute_wallet_transfer(
        'cricket-loss-'||v_bet.id::text,'CRICKET_LOSS_'||v_bet.id::text,'BET_LOSS_TREASURY',
        v_bet.stake,v_escrow.id,v_treasury.id,
        jsonb_build_object('cricket_match_id',p_match_id,'cricket_bet_id',v_bet.id,'purpose','losing_stake_collection'),
        v_now,'led-cricket-loss-debit-'||v_bet.id::text,'Losing Cricket stake collected',
        'led-cricket-loss-credit-'||v_bet.id::text,'Losing Cricket stake to Treasury'
      );
      UPDATE public.cricket_virtual_bets SET status='LOST',settled_at=v_now
        WHERE id=v_bet.id AND status='OPEN';
      v_lost:=v_lost+1;
    END IF;
    v_settled:=v_settled+1;
  END LOOP;

  RETURN jsonb_build_object(
    'settled',v_settled,'won',v_won,'lost',v_lost,'refunded',v_refunded,'outcome',p_outcome
  );
END $$;

REVOKE ALL ON FUNCTION public.cricket_settle_virtual_token_bets_core(TEXT,TEXT,TEXT,BOOLEAN)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_settle_virtual_token_bets_core(TEXT,TEXT,TEXT,BOOLEAN)
  TO service_role;

CREATE OR REPLACE FUNCTION public.cricket_settle_virtual_token_bets(
  p_match_id TEXT,p_market_type TEXT,p_outcome TEXT,p_actor_id TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  m public.cricket_betting_markets%ROWTYPE;
  match_row public.cricket_matches%ROWTYPE;
  r JSONB;
  v_early_toss BOOLEAN:=FALSE;
BEGIN
  IF p_market_type NOT IN ('MATCH_ODDS','BOOKMAKER','TOSS')
     OR p_outcome NOT IN ('A','B','VOID') THEN
    RAISE EXCEPTION 'INVALID_CRICKET_BET_OUTCOME';
  END IF;

  SELECT * INTO match_row FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;

  IF p_market_type='TOSS' THEN
    IF match_row.toss_winner IS NULL THEN RAISE EXCEPTION 'CRICKET_TOSS_NOT_RECORDED'; END IF;
    IF p_outcome<>'VOID' AND p_outcome<>(CASE WHEN match_row.toss_winner=match_row.team_a THEN 'A' ELSE 'B' END) THEN
      RAISE EXCEPTION 'TOSS_OUTCOME_MUST_MATCH_RECORDED_TOSS';
    END IF;
    v_early_toss:=TRUE;
  ELSIF match_row.status NOT IN ('COMPLETED','ABANDONED') THEN
    RAISE EXCEPTION 'CRICKET_MATCH_MUST_BE_COMPLETED_OR_ABANDONED';
  END IF;

  SELECT * INTO m FROM public.cricket_betting_markets WHERE match_id=p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MARKET_NOT_FOUND'; END IF;

  -- Keep other markets untouched while the legacy wallet settlement logic processes this market.
  UPDATE public.cricket_virtual_bets SET status='PENDING_SETTLEMENT'
    WHERE match_id=p_match_id AND status='OPEN' AND market_type<>p_market_type;

  r:=public.cricket_settle_virtual_token_bets_core(p_match_id,p_outcome,p_actor_id,v_early_toss);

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

REVOKE ALL ON FUNCTION public.cricket_settle_virtual_token_bets(TEXT,TEXT,TEXT,TEXT)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_settle_virtual_token_bets(TEXT,TEXT,TEXT,TEXT)
  TO service_role;
NOTIFY pgrst,'reload schema';
