-- Preserve the established six-argument Back/Lay wallet placement RPC.
-- Repair only the market-aware settlement adapter, using the same liability and
-- payout rules as the existing cricket Back/Lay settlement implementation.
ALTER TABLE public.cricket_virtual_bets
  ADD COLUMN IF NOT EXISTS bet_side TEXT NOT NULL DEFAULT 'BACK',
  ADD COLUMN IF NOT EXISTS liability NUMERIC(18,2) NOT NULL DEFAULT 0;

UPDATE public.cricket_virtual_bets
   SET bet_side='BACK'
 WHERE bet_side IS NULL;
UPDATE public.cricket_virtual_bets
   SET liability=CASE WHEN bet_side='LAY' THEN round(stake*(odds-1),2) ELSE stake END
 WHERE liability IS NULL OR liability<=0;

ALTER TABLE public.cricket_virtual_bets
  ALTER COLUMN bet_side SET DEFAULT 'BACK',
  ALTER COLUMN bet_side SET NOT NULL,
  ALTER COLUMN liability SET DEFAULT 0,
  ALTER COLUMN liability SET NOT NULL;

ALTER TABLE public.cricket_virtual_bets
  DROP CONSTRAINT IF EXISTS cricket_virtual_bets_bet_side_check;
ALTER TABLE public.cricket_virtual_bets
  ADD CONSTRAINT cricket_virtual_bets_bet_side_check
  CHECK (bet_side IN ('BACK','LAY'));

-- Same atomic escrow/treasury settlement as the original Back/Lay RPC, with
-- one controlled exception: Toss bets may settle immediately after toss.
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
  v_locked NUMERIC(18,2);
  v_now TIMESTAMPTZ:=NOW();
  v_transfer JSONB;
  v_settled INTEGER:=0;
  v_won INTEGER:=0;
  v_lost INTEGER:=0;
  v_refunded INTEGER:=0;
BEGIN
  IF p_outcome NOT IN ('A','B','VOID') THEN
    RAISE EXCEPTION 'INVALID_CRICKET_BET_OUTCOME';
  END IF;

  SELECT * INTO v_match FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;
  IF NOT p_allow_early_toss AND v_match.status NOT IN ('COMPLETED','ABANDONED') THEN
    RAISE EXCEPTION 'CRICKET_MATCH_MUST_BE_COMPLETED_OR_ABANDONED';
  END IF;

  UPDATE public.cricket_betting_markets
     SET betting_open=FALSE,updated_by=p_actor_id,updated_at=v_now
   WHERE match_id=p_match_id;

  SELECT * INTO v_escrow FROM public.wallets
   WHERE id='wallet-system-escrow' AND wallet_type='ESCROW' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'BET_ESCROW_WALLET_NOT_FOUND'; END IF;
  SELECT * INTO v_treasury FROM public.wallets
   WHERE id='wallet-system-treasury' AND wallet_type='TREASURY' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'TREASURY_WALLET_NOT_FOUND'; END IF;

  FOR v_bet IN
    SELECT * FROM public.cricket_virtual_bets
     WHERE match_id=p_match_id AND status='OPEN'
     ORDER BY id FOR UPDATE
  LOOP
    SELECT * INTO v_player FROM public.wallets
     WHERE user_id=v_bet.user_id AND wallet_type='PLAYER' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_PLAYER_MAIN_WALLET_NOT_FOUND'; END IF;

    v_locked:=CASE WHEN v_bet.bet_side='BACK' THEN v_bet.stake ELSE v_bet.liability END;

    IF p_outcome='VOID' THEN
      v_transfer:=public.execute_wallet_transfer(
        'cricket-refund-'||v_bet.id::text,'CRICKET_REFUND_'||v_bet.id::text,'BET_ESCROW_REFUND',
        v_locked,v_escrow.id,v_player.id,
        jsonb_build_object('cricket_match_id',p_match_id,'cricket_bet_id',v_bet.id,'outcome','VOID'),
        v_now,'led-cricket-refund-debit-'||v_bet.id::text,'Cricket void refund from escrow',
        'led-cricket-refund-credit-'||v_bet.id::text,'Cricket void refund to Main Wallet'
      );
      UPDATE public.cricket_virtual_bets SET status='REFUNDED',settled_at=v_now
       WHERE id=v_bet.id AND status='OPEN';
      v_refunded:=v_refunded+1;

    ELSIF (v_bet.bet_side='BACK' AND v_bet.selection=p_outcome)
       OR (v_bet.bet_side='LAY' AND v_bet.selection<>p_outcome) THEN
      IF v_bet.bet_side='BACK' THEN
        v_transfer:=public.execute_wallet_transfer(
          'cricket-back-win-stake-'||v_bet.id::text,'CRICKET_BACK_WIN_STAKE_'||v_bet.id::text,'BET_WIN_STAKE_TREASURY',
          v_bet.stake,v_escrow.id,v_treasury.id,
          jsonb_build_object('cricket_match_id',p_match_id,'cricket_bet_id',v_bet.id),
          v_now,'led-cricket-back-win-stake-debit-'||v_bet.id::text,'Winning Cricket Back stake collected',
          'led-cricket-back-win-stake-credit-'||v_bet.id::text,'Winning Cricket Back stake to Treasury'
        );
        v_transfer:=public.execute_wallet_transfer(
          'cricket-back-payout-'||v_bet.id::text,'CRICKET_BACK_PAYOUT_'||v_bet.id::text,'BET_WIN_PAYOUT',
          v_bet.potential_return,v_treasury.id,v_player.id,
          jsonb_build_object('cricket_match_id',p_match_id,'cricket_bet_id',v_bet.id,'odds',v_bet.odds),
          v_now,'led-cricket-back-payout-debit-'||v_bet.id::text,'Cricket Back winning payout from Treasury',
          'led-cricket-back-payout-credit-'||v_bet.id::text,'Cricket Back winning payout to Main Wallet'
        );
      ELSE
        v_transfer:=public.execute_wallet_transfer(
          'cricket-lay-liability-refund-'||v_bet.id::text,'CRICKET_LAY_LIABILITY_REFUND_'||v_bet.id::text,'BET_ESCROW_REFUND',
          v_bet.liability,v_escrow.id,v_player.id,
          jsonb_build_object('cricket_match_id',p_match_id,'cricket_bet_id',v_bet.id),
          v_now,'led-cricket-lay-liability-debit-'||v_bet.id::text,'Cricket Lay liability returned',
          'led-cricket-lay-liability-credit-'||v_bet.id::text,'Cricket Lay liability to Main Wallet'
        );
        v_transfer:=public.execute_wallet_transfer(
          'cricket-lay-profit-'||v_bet.id::text,'CRICKET_LAY_PROFIT_'||v_bet.id::text,'BET_WIN_PAYOUT',
          v_bet.stake,v_treasury.id,v_player.id,
          jsonb_build_object('cricket_match_id',p_match_id,'cricket_bet_id',v_bet.id,'odds',v_bet.odds),
          v_now,'led-cricket-lay-profit-debit-'||v_bet.id::text,'Cricket Lay profit from Treasury',
          'led-cricket-lay-profit-credit-'||v_bet.id::text,'Cricket Lay profit to Main Wallet'
        );
      END IF;
      UPDATE public.cricket_virtual_bets SET status='WON',settled_at=v_now
       WHERE id=v_bet.id AND status='OPEN';
      v_won:=v_won+1;

    ELSE
      v_transfer:=public.execute_wallet_transfer(
        'cricket-bet-loss-'||v_bet.id::text,'CRICKET_BET_LOSS_'||v_bet.id::text,'BET_LOSS_TREASURY',
        v_locked,v_escrow.id,v_treasury.id,
        jsonb_build_object('cricket_match_id',p_match_id,'cricket_bet_id',v_bet.id,'side',v_bet.bet_side),
        v_now,'led-cricket-bet-loss-debit-'||v_bet.id::text,'Losing Cricket stake/liability collected',
        'led-cricket-bet-loss-credit-'||v_bet.id::text,'Losing Cricket stake/liability to Treasury'
      );
      UPDATE public.cricket_virtual_bets SET status='LOST',settled_at=v_now
       WHERE id=v_bet.id AND status='OPEN';
      v_lost:=v_lost+1;
    END IF;
    v_settled:=v_settled+1;
  END LOOP;

  RETURN jsonb_build_object('settled',v_settled,'won',v_won,'lost',v_lost,
    'refunded',v_refunded,'outcome',p_outcome);
END $$;

CREATE OR REPLACE FUNCTION public.cricket_settle_virtual_token_bets(
  p_match_id TEXT,p_market_type TEXT,p_outcome TEXT,p_actor_id TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  v_market public.cricket_betting_markets%ROWTYPE;
  v_match public.cricket_matches%ROWTYPE;
  v_result JSONB;
  v_early_toss BOOLEAN:=FALSE;
BEGIN
  IF p_market_type NOT IN ('MATCH_ODDS','BOOKMAKER','TOSS')
     OR p_outcome NOT IN ('A','B','VOID') THEN
    RAISE EXCEPTION 'INVALID_CRICKET_BET_OUTCOME';
  END IF;

  SELECT * INTO v_match FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;

  v_early_toss:=(p_outcome='VOID');
  IF p_market_type='TOSS' THEN
    IF p_outcome<>'VOID' THEN
      IF v_match.toss_winner IS NULL THEN RAISE EXCEPTION 'CRICKET_TOSS_NOT_RECORDED'; END IF;
      IF p_outcome<>(CASE WHEN v_match.toss_winner=v_match.team_a THEN 'A' ELSE 'B' END) THEN
        RAISE EXCEPTION 'TOSS_OUTCOME_MUST_MATCH_RECORDED_TOSS';
      END IF;
    END IF;
    v_early_toss:=TRUE;
  ELSIF p_outcome<>'VOID' AND v_match.status NOT IN ('COMPLETED','ABANDONED') THEN
    RAISE EXCEPTION 'CRICKET_MATCH_MUST_BE_COMPLETED_OR_ABANDONED';
  END IF;

  SELECT * INTO v_market FROM public.cricket_betting_markets
   WHERE match_id=p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MARKET_NOT_FOUND'; END IF;

  -- Park other markets' OPEN bets so the existing Back/Lay settlement loop
  -- processes only the market requested here, within this same transaction.
  UPDATE public.cricket_virtual_bets
     SET status='PENDING_SETTLEMENT'
   WHERE match_id=p_match_id AND status='OPEN' AND market_type<>p_market_type;

  v_result:=public.cricket_settle_virtual_token_bets_core(
    p_match_id,p_outcome,p_actor_id,v_early_toss
  );

  UPDATE public.cricket_virtual_bets SET status='OPEN'
   WHERE match_id=p_match_id AND status='PENDING_SETTLEMENT';

  UPDATE public.cricket_betting_markets SET
    betting_open=CASE WHEN p_market_type='MATCH_ODDS' THEN FALSE ELSE v_market.betting_open END,
    bookmaker_betting_open=CASE WHEN p_market_type='BOOKMAKER' THEN FALSE ELSE v_market.bookmaker_betting_open END,
    toss_betting_open=CASE WHEN p_market_type='TOSS' THEN FALSE ELSE v_market.toss_betting_open END,
    updated_by=p_actor_id,updated_at=NOW()
   WHERE match_id=p_match_id;

  RETURN v_result||jsonb_build_object('marketType',p_market_type);
END $$;

REVOKE ALL ON FUNCTION public.cricket_settle_virtual_token_bets_core(TEXT,TEXT,TEXT,BOOLEAN)
  FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.cricket_settle_virtual_token_bets(TEXT,TEXT,TEXT,TEXT)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_settle_virtual_token_bets_core(TEXT,TEXT,TEXT,BOOLEAN)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.cricket_settle_virtual_token_bets(TEXT,TEXT,TEXT,TEXT)
  TO service_role;
NOTIFY pgrst,'reload schema';
