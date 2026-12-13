-- Move Cricket betting onto the existing player Main Wallet and shared escrow.
-- Legacy Cricket-only balances, bets, and ledger were verified empty before this migration.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.cricket_token_accounts WHERE balance <> 0)
     OR EXISTS (SELECT 1 FROM public.cricket_token_ledger)
     OR EXISTS (SELECT 1 FROM public.cricket_virtual_bets) THEN
    RAISE EXCEPTION 'CRICKET_LEGACY_TOKEN_DATA_NOT_EMPTY: refusing to discard legacy Cricket balances, ledger, or bets';
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.cricket_issue_virtual_tokens(TEXT,NUMERIC,TEXT,TEXT);
DROP FUNCTION IF EXISTS public.cricket_place_virtual_token_bet(TEXT,TEXT,TEXT,NUMERIC,TEXT);
DROP FUNCTION IF EXISTS public.cricket_settle_virtual_token_bets(TEXT,TEXT,TEXT);
DROP TABLE IF EXISTS public.cricket_token_ledger;
DROP TABLE IF EXISTS public.cricket_token_accounts;

CREATE OR REPLACE FUNCTION public.cricket_place_virtual_token_bet(
  p_match_id TEXT,p_user_id TEXT,p_selection TEXT,p_stake NUMERIC,p_idempotency_key TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  v_match public.cricket_matches%ROWTYPE;
  v_market public.cricket_betting_markets%ROWTYPE;
  v_player public.wallets%ROWTYPE;
  v_escrow public.wallets%ROWTYPE;
  v_existing public.cricket_virtual_bets%ROWTYPE;
  v_bet public.cricket_virtual_bets%ROWTYPE;
  v_odds NUMERIC(10,2);
  v_bet_id UUID:=gen_random_uuid();
  v_now TIMESTAMPTZ:=NOW();
  v_transfer JSONB;
BEGIN
  IF p_selection NOT IN ('A','B') OR p_stake IS NULL OR p_stake<=0 OR p_stake<>round(p_stake,2)
     OR p_stake>100000 OR COALESCE(length(btrim(p_idempotency_key)),0)<8
     OR length(p_idempotency_key)>180 OR COALESCE(btrim(p_user_id),'')='' THEN
    RAISE EXCEPTION 'INVALID_CRICKET_BET';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('CRICKET_BET:'||p_idempotency_key,0));
  SELECT * INTO v_existing FROM public.cricket_virtual_bets WHERE idempotency_key=p_idempotency_key;
  IF FOUND THEN
    IF v_existing.user_id IS DISTINCT FROM p_user_id OR v_existing.match_id IS DISTINCT FROM p_match_id
       OR v_existing.selection IS DISTINCT FROM p_selection OR v_existing.stake IS DISTINCT FROM p_stake THEN
      RAISE EXCEPTION 'CRICKET_IDEMPOTENCY_KEY_REUSED';
    END IF;
    SELECT * INTO v_player FROM public.wallets WHERE user_id=p_user_id AND wallet_type='PLAYER';
    RETURN jsonb_build_object('bet',to_jsonb(v_existing),'balance',v_player.balance,'duplicate',true);
  END IF;
  SELECT * INTO v_match FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;
  IF v_match.status NOT IN ('SCHEDULED','LIVE','INNINGS_BREAK') THEN RAISE EXCEPTION 'CRICKET_BETTING_MATCH_NOT_OPEN'; END IF;
  SELECT * INTO v_market FROM public.cricket_betting_markets WHERE match_id=p_match_id FOR UPDATE;
  IF NOT FOUND OR NOT v_market.betting_open THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
  SELECT * INTO v_player FROM public.wallets WHERE user_id=p_user_id AND wallet_type='PLAYER';
  IF NOT FOUND THEN RAISE EXCEPTION 'MAIN_WALLET_NOT_FOUND'; END IF;
  SELECT * INTO v_escrow FROM public.wallets WHERE id='wallet-system-escrow' AND wallet_type='ESCROW';
  IF NOT FOUND THEN RAISE EXCEPTION 'BET_ESCROW_WALLET_NOT_FOUND'; END IF;
  IF v_player.balance<p_stake THEN RAISE EXCEPTION 'INSUFFICIENT_MAIN_WALLET_BALANCE'; END IF;
  v_odds:=CASE WHEN p_selection='A' THEN v_market.odds_a ELSE v_market.odds_b END;
  v_transfer:=public.execute_wallet_transfer(
    'cricket-lock-'||v_bet_id::text,'CRICKET_BET_LOCK_'||p_idempotency_key,'BET_ESCROW_LOCK',
    p_stake,v_player.id,v_escrow.id,
    jsonb_build_object('cricket_match_id',p_match_id,'cricket_bet_id',v_bet_id,'cricket_user_id',p_user_id),
    v_now,'led-cricket-debit-'||v_bet_id::text,'Cricket virtual token stake from Main Wallet',
    'led-cricket-credit-'||v_bet_id::text,'Cricket virtual token stake to shared escrow'
  );
  INSERT INTO public.cricket_virtual_bets(id,match_id,user_id,selection,odds,stake,potential_return,status,idempotency_key,created_at)
  VALUES(v_bet_id,p_match_id,p_user_id,p_selection,v_odds,p_stake,round(p_stake*v_odds,2),'OPEN',p_idempotency_key,v_now)
  RETURNING * INTO v_bet;
  SELECT * INTO v_player FROM public.wallets WHERE id=v_player.id;
  RETURN jsonb_build_object('bet',to_jsonb(v_bet),'balance',v_player.balance,'duplicate',false);
END $$;

CREATE OR REPLACE FUNCTION public.cricket_settle_virtual_token_bets(
  p_match_id TEXT,p_outcome TEXT,p_actor_id TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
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
  IF v_match.status NOT IN ('COMPLETED','ABANDONED') THEN RAISE EXCEPTION 'CRICKET_MATCH_MUST_BE_COMPLETED_OR_ABANDONED'; END IF;
  UPDATE public.cricket_betting_markets SET betting_open=FALSE,updated_by=p_actor_id,updated_at=v_now WHERE match_id=p_match_id;
  SELECT * INTO v_escrow FROM public.wallets WHERE id='wallet-system-escrow' AND wallet_type='ESCROW';
  IF NOT FOUND THEN RAISE EXCEPTION 'BET_ESCROW_WALLET_NOT_FOUND'; END IF;
  SELECT * INTO v_treasury FROM public.wallets WHERE id='wallet-system-treasury' AND wallet_type='TREASURY';
  IF NOT FOUND THEN RAISE EXCEPTION 'TREASURY_WALLET_NOT_FOUND'; END IF;
  FOR v_bet IN SELECT * FROM public.cricket_virtual_bets WHERE match_id=p_match_id AND status='OPEN' ORDER BY id FOR UPDATE LOOP
    SELECT * INTO v_player FROM public.wallets WHERE user_id=v_bet.user_id AND wallet_type='PLAYER';
    IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_PLAYER_MAIN_WALLET_NOT_FOUND'; END IF;
    IF p_outcome='VOID' THEN
      v_transfer:=public.execute_wallet_transfer(
        'cricket-refund-'||v_bet.id::text,'CRICKET_REFUND_'||v_bet.id::text,'BET_ESCROW_REFUND',
        v_bet.stake,v_escrow.id,v_player.id,
        jsonb_build_object('cricket_match_id',p_match_id,'cricket_bet_id',v_bet.id,'outcome','VOID'),
        v_now,'led-cricket-refund-debit-'||v_bet.id::text,'Cricket void refund from escrow',
        'led-cricket-refund-credit-'||v_bet.id::text,'Cricket void refund to Main Wallet'
      );
      UPDATE public.cricket_virtual_bets SET status='REFUNDED',settled_at=v_now WHERE id=v_bet.id AND status='OPEN';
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
      UPDATE public.cricket_virtual_bets SET status='WON',settled_at=v_now WHERE id=v_bet.id AND status='OPEN';
      v_won:=v_won+1;
    ELSE
      v_transfer:=public.execute_wallet_transfer(
        'cricket-loss-'||v_bet.id::text,'CRICKET_LOSS_'||v_bet.id::text,'BET_LOSS_TREASURY',
        v_bet.stake,v_escrow.id,v_treasury.id,
        jsonb_build_object('cricket_match_id',p_match_id,'cricket_bet_id',v_bet.id,'purpose','losing_stake_collection'),
        v_now,'led-cricket-loss-debit-'||v_bet.id::text,'Losing Cricket stake collected',
        'led-cricket-loss-credit-'||v_bet.id::text,'Losing Cricket stake to Treasury'
      );
      UPDATE public.cricket_virtual_bets SET status='LOST',settled_at=v_now WHERE id=v_bet.id AND status='OPEN';
      v_lost:=v_lost+1;
    END IF;
    v_settled:=v_settled+1;
  END LOOP;
  RETURN jsonb_build_object('settled',v_settled,'won',v_won,'lost',v_lost,'refunded',v_refunded,'outcome',p_outcome);
END $$;

REVOKE ALL ON FUNCTION public.cricket_place_virtual_token_bet(TEXT,TEXT,TEXT,NUMERIC,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.cricket_settle_virtual_token_bets(TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_place_virtual_token_bet(TEXT,TEXT,TEXT,NUMERIC,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.cricket_settle_virtual_token_bets(TEXT,TEXT,TEXT) TO service_role;
NOTIFY pgrst,'reload schema';
