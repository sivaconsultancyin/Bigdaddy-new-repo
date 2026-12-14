-- Correct Back/Lay stake locking, odds snapshots, and independent market settlement.
-- The requested stake is the Back stake or Lay profit target. Escrow holds the
-- Back stake or (Lay stake * (odds - 1)) liability.
ALTER TABLE public.cricket_virtual_bets
  ADD COLUMN IF NOT EXISTS bet_side TEXT NOT NULL DEFAULT 'BACK',
  ADD COLUMN IF NOT EXISTS liability NUMERIC(18,2);

UPDATE public.cricket_virtual_bets
   SET liability=stake
 WHERE liability IS NULL OR liability<=0;
UPDATE public.cricket_virtual_bets
   SET bet_side='BACK'
 WHERE bet_side IS NULL;

ALTER TABLE public.cricket_virtual_bets
  ALTER COLUMN liability SET NOT NULL,
  ALTER COLUMN liability SET DEFAULT 0,
  ALTER COLUMN bet_side SET NOT NULL,
  ALTER COLUMN bet_side SET DEFAULT 'BACK';

ALTER TABLE public.cricket_virtual_bets
  DROP CONSTRAINT IF EXISTS cricket_virtual_bets_bet_side_check;
ALTER TABLE public.cricket_virtual_bets
  ADD CONSTRAINT cricket_virtual_bets_bet_side_check
  CHECK (bet_side IN ('BACK','LAY'));

-- Keep the legacy 5-argument wallet/escrow RPC as the single atomic debit path.
-- This adapter temporarily supplies the selected market's chosen Back/Lay odds,
-- locks the correct amount, and then persists the user's requested stake + snapshot.
CREATE OR REPLACE FUNCTION public.cricket_place_virtual_token_bet(
  p_match_id TEXT,
  p_user_id TEXT,
  p_selection TEXT,
  p_side TEXT,
  p_stake NUMERIC,
  p_idempotency_key TEXT,
  p_market_type TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  v_match public.cricket_matches%ROWTYPE;
  v_market public.cricket_betting_markets%ROWTYPE;
  v_existing public.cricket_virtual_bets%ROWTYPE;
  v_bet public.cricket_virtual_bets%ROWTYPE;
  v_player public.wallets%ROWTYPE;
  v_odds_a NUMERIC(10,2);
  v_odds_b NUMERIC(10,2);
  v_odds NUMERIC(10,2);
  v_liability NUMERIC(18,2);
  v_transfer_result JSONB;
  v_result JSONB;
BEGIN
  IF p_selection NOT IN ('A','B') OR p_side NOT IN ('BACK','LAY')
     OR p_market_type NOT IN ('MATCH_ODDS','BOOKMAKER','TOSS')
     OR p_stake IS NULL OR p_stake<=0 OR p_stake<>round(p_stake,2)
     OR p_stake>100000 OR COALESCE(length(btrim(p_idempotency_key)),0)<8
     OR length(p_idempotency_key)>180 OR COALESCE(btrim(p_user_id),'')='' THEN
    RAISE EXCEPTION 'INVALID_CRICKET_BET';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('CRICKET_BET:'||p_idempotency_key,0));

  SELECT * INTO v_existing
    FROM public.cricket_virtual_bets
   WHERE idempotency_key=p_idempotency_key
   FOR UPDATE;
  IF FOUND THEN
    IF v_existing.user_id IS DISTINCT FROM p_user_id
       OR v_existing.match_id IS DISTINCT FROM p_match_id
       OR v_existing.selection IS DISTINCT FROM p_selection
       OR v_existing.bet_side IS DISTINCT FROM p_side
       OR v_existing.market_type IS DISTINCT FROM p_market_type
       OR v_existing.stake IS DISTINCT FROM p_stake THEN
      RAISE EXCEPTION 'CRICKET_IDEMPOTENCY_KEY_REUSED';
    END IF;
    SELECT * INTO v_player FROM public.wallets
     WHERE user_id=p_user_id AND wallet_type='PLAYER';
    RETURN jsonb_build_object('bet',to_jsonb(v_existing),'balance',v_player.balance,'duplicate',true);
  END IF;

  SELECT * INTO v_match FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;
  IF v_match.status NOT IN ('SCHEDULED','LIVE','INNINGS_BREAK') THEN
    RAISE EXCEPTION 'CRICKET_BETTING_MATCH_NOT_OPEN';
  END IF;

  SELECT * INTO v_market FROM public.cricket_betting_markets
   WHERE match_id=p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;

  IF p_market_type='MATCH_ODDS' THEN
    IF NOT v_market.betting_open THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
    v_odds_a:=CASE WHEN p_side='BACK' THEN v_market.back_odds_a ELSE v_market.lay_odds_a END;
    v_odds_b:=CASE WHEN p_side='BACK' THEN v_market.back_odds_b ELSE v_market.lay_odds_b END;
  ELSIF p_market_type='BOOKMAKER' THEN
    IF NOT v_market.bookmaker_betting_open THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
    v_odds_a:=CASE WHEN p_side='BACK' THEN v_market.bookmaker_back_odds_a ELSE v_market.bookmaker_lay_odds_a END;
    v_odds_b:=CASE WHEN p_side='BACK' THEN v_market.bookmaker_back_odds_b ELSE v_market.bookmaker_lay_odds_b END;
  ELSE
    IF NOT v_market.toss_betting_open THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
    v_odds_a:=CASE WHEN p_side='BACK' THEN v_market.toss_back_odds_a ELSE v_market.toss_lay_odds_a END;
    v_odds_b:=CASE WHEN p_side='BACK' THEN v_market.toss_back_odds_b ELSE v_market.toss_lay_odds_b END;
  END IF;

  v_odds:=CASE WHEN p_selection='A' THEN v_odds_a ELSE v_odds_b END;
  IF v_odds_a IS NULL OR v_odds_b IS NULL
     OR v_odds_a<1.01 OR v_odds_b<1.01
     OR v_odds_a>1000 OR v_odds_b>1000 THEN
    RAISE EXCEPTION 'INVALID_CRICKET_ODDS';
  END IF;

  v_liability:=CASE WHEN p_side='BACK' THEN p_stake ELSE round(p_stake*(v_odds-1),2) END;
  IF v_liability<=0 OR v_liability>100000 THEN
    RAISE EXCEPTION 'CRICKET_LIABILITY_LIMIT_EXCEEDED';
  END IF;

  -- The legacy RPC reads odds_a/odds_b and betting_open. This row is locked
  -- for this transaction; restore every original value before commit.
  UPDATE public.cricket_betting_markets
     SET odds_a=v_odds_a,odds_b=v_odds_b,betting_open=TRUE
   WHERE match_id=p_match_id;

  v_result:=public.cricket_place_virtual_token_bet(
    p_match_id,p_user_id,p_selection,v_liability,p_idempotency_key
  );

  UPDATE public.cricket_virtual_bets
     SET market_type=p_market_type,
         bet_side=p_side,
         stake=p_stake,
         liability=v_liability,
         odds=v_odds,
         potential_return=CASE
           WHEN p_side='BACK' THEN round(p_stake*v_odds,2)
           ELSE p_stake
         END
   WHERE id=(v_result->'bet'->>'id')::UUID
   RETURNING * INTO v_bet;

  UPDATE public.cricket_betting_markets
     SET odds_a=v_market.odds_a,odds_b=v_market.odds_b,
         back_odds_a=v_market.back_odds_a,lay_odds_a=v_market.lay_odds_a,
         back_odds_b=v_market.back_odds_b,lay_odds_b=v_market.lay_odds_b,
         betting_open=v_market.betting_open
   WHERE match_id=p_match_id;

  RETURN v_result||jsonb_build_object('bet',to_jsonb(v_bet),'marketType',p_market_type,
    'betSide',p_side,'lockedLiability',v_liability,'odds',v_odds);
END $$;

-- Settle one market only. Back wins when its selection wins; Lay wins when
-- its selected team loses. Every payout/refund uses the existing Main Wallet
-- and shared escrow/treasury transfer ledger.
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
  v_wins BOOLEAN;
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

  SELECT * INTO v_escrow FROM public.wallets
   WHERE id='wallet-system-escrow' AND wallet_type='ESCROW';
  IF NOT FOUND THEN RAISE EXCEPTION 'BET_ESCROW_WALLET_NOT_FOUND'; END IF;
  SELECT * INTO v_treasury FROM public.wallets
   WHERE id='wallet-system-treasury' AND wallet_type='TREASURY';
  IF NOT FOUND THEN RAISE EXCEPTION 'TREASURY_WALLET_NOT_FOUND'; END IF;

  FOR v_bet IN
    SELECT * FROM public.cricket_virtual_bets
     WHERE match_id=p_match_id AND status='OPEN'
     ORDER BY id FOR UPDATE
  LOOP
    v_locked:=COALESCE(NULLIF(v_bet.liability,0),v_bet.stake);
    SELECT * INTO v_player FROM public.wallets
     WHERE user_id=v_bet.user_id AND wallet_type='PLAYER';
    IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_PLAYER_MAIN_WALLET_NOT_FOUND'; END IF;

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
    ELSE
      v_wins:=CASE WHEN v_bet.bet_side='LAY'
        THEN v_bet.selection<>p_outcome
        ELSE v_bet.selection=p_outcome END;

      IF v_wins AND v_bet.bet_side='LAY' THEN
        -- Return the Lay liability, then credit the Lay profit from treasury.
        v_transfer:=public.execute_wallet_transfer(
          'cricket-lay-liability-return-'||v_bet.id::text,
          'CRICKET_LAY_LIABILITY_RETURN_'||v_bet.id::text,'BET_ESCROW_REFUND',
          v_locked,v_escrow.id,v_player.id,
          jsonb_build_object('cricket_match_id',p_match_id,'cricket_bet_id',v_bet.id,'purpose','lay_liability_return'),
          v_now,'led-cricket-lay-liability-debit-'||v_bet.id::text,'Cricket Lay liability returned from escrow',
          'led-cricket-lay-liability-credit-'||v_bet.id::text,'Cricket Lay liability returned to Main Wallet'
        );
        v_transfer:=public.execute_wallet_transfer(
          'cricket-lay-profit-'||v_bet.id::text,
          'CRICKET_LAY_PROFIT_'||v_bet.id::text,'BET_WIN_PAYOUT',
          v_bet.potential_return,v_treasury.id,v_player.id,
          jsonb_build_object('cricket_match_id',p_match_id,'cricket_bet_id',v_bet.id,'odds',v_bet.odds,'purpose','lay_profit'),
          v_now,'led-cricket-lay-profit-debit-'||v_bet.id::text,'Cricket Lay profit from Treasury',
          'led-cricket-lay-profit-credit-'||v_bet.id::text,'Cricket Lay profit to Main Wallet'
        );
      ELSIF v_wins THEN
        v_transfer:=public.execute_wallet_transfer(
          'cricket-win-stake-'||v_bet.id::text,'CRICKET_WIN_STAKE_'||v_bet.id::text,'BET_WIN_STAKE_TREASURY',
          v_locked,v_escrow.id,v_treasury.id,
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
      ELSE
        v_transfer:=public.execute_wallet_transfer(
          'cricket-loss-'||v_bet.id::text,'CRICKET_LOSS_'||v_bet.id::text,'BET_LOSS_TREASURY',
          v_locked,v_escrow.id,v_treasury.id,
          jsonb_build_object('cricket_match_id',p_match_id,'cricket_bet_id',v_bet.id,'purpose','losing_stake_collection'),
          v_now,'led-cricket-loss-debit-'||v_bet.id::text,'Losing Cricket stake collected',
          'led-cricket-loss-credit-'||v_bet.id::text,'Losing Cricket stake to Treasury'
        );
      END IF;

      UPDATE public.cricket_virtual_bets
         SET status=CASE WHEN v_wins THEN 'WON' ELSE 'LOST' END,settled_at=v_now
       WHERE id=v_bet.id AND status='OPEN';
      IF v_wins THEN v_won:=v_won+1; ELSE v_lost:=v_lost+1; END IF;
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

  IF p_market_type='TOSS' THEN
    IF v_match.toss_winner IS NULL THEN RAISE EXCEPTION 'CRICKET_TOSS_NOT_RECORDED'; END IF;
    IF p_outcome<>'VOID'
       AND p_outcome<>(CASE WHEN v_match.toss_winner=v_match.team_a THEN 'A' ELSE 'B' END) THEN
      RAISE EXCEPTION 'TOSS_OUTCOME_MUST_MATCH_RECORDED_TOSS';
    END IF;
    v_early_toss:=TRUE;
  ELSIF v_match.status NOT IN ('COMPLETED','ABANDONED') THEN
    RAISE EXCEPTION 'CRICKET_MATCH_MUST_BE_COMPLETED_OR_ABANDONED';
  END IF;

  SELECT * INTO v_market FROM public.cricket_betting_markets
   WHERE match_id=p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MARKET_NOT_FOUND'; END IF;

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

REVOKE ALL ON FUNCTION public.cricket_place_virtual_token_bet(TEXT,TEXT,TEXT,TEXT,NUMERIC,TEXT,TEXT)
  FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.cricket_settle_virtual_token_bets_core(TEXT,TEXT,TEXT,BOOLEAN)
  FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.cricket_settle_virtual_token_bets(TEXT,TEXT,TEXT,TEXT)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_place_virtual_token_bet(TEXT,TEXT,TEXT,TEXT,NUMERIC,TEXT,TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.cricket_settle_virtual_token_bets_core(TEXT,TEXT,TEXT,BOOLEAN)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.cricket_settle_virtual_token_bets(TEXT,TEXT,TEXT,TEXT)
  TO service_role;
NOTIFY pgrst,'reload schema';
