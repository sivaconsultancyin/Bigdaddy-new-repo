-- Separate virtual-token economy for cricket. Never touches the cash/game wallet.
CREATE TABLE IF NOT EXISTS public.cricket_token_accounts (
  user_id TEXT PRIMARY KEY,
  balance NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (balance >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS public.cricket_token_ledger (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id TEXT NOT NULL,
  match_id TEXT,
  bet_id UUID,
  entry_type TEXT NOT NULL CHECK (entry_type IN ('ISSUE','BET_STAKE','BET_WIN','BET_REFUND')),
  amount NUMERIC(18,2) NOT NULL CHECK (amount <> 0),
  idempotency_key TEXT NOT NULL UNIQUE,
  actor_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS public.cricket_betting_markets (
  match_id TEXT PRIMARY KEY REFERENCES public.cricket_matches(id) ON DELETE CASCADE,
  odds_a NUMERIC(10,2) NOT NULL CHECK (odds_a >= 1 AND odds_a <= 1000),
  odds_b NUMERIC(10,2) NOT NULL CHECK (odds_b >= 1 AND odds_b <= 1000),
  betting_open BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS public.cricket_virtual_bets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id TEXT NOT NULL REFERENCES public.cricket_matches(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  selection CHAR(1) NOT NULL CHECK (selection IN ('A','B')),
  odds NUMERIC(10,2) NOT NULL CHECK (odds >= 1 AND odds <= 1000),
  stake NUMERIC(18,2) NOT NULL CHECK (stake > 0),
  potential_return NUMERIC(18,2) NOT NULL CHECK (potential_return >= stake),
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','WON','LOST','REFUNDED')),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  settled_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_cricket_virtual_bets_match ON public.cricket_virtual_bets(match_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cricket_virtual_bets_user ON public.cricket_virtual_bets(user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cricket_token_ledger_user ON public.cricket_token_ledger(user_id,created_at DESC);
ALTER TABLE public.cricket_token_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cricket_token_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cricket_betting_markets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cricket_virtual_bets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cricket_token_accounts,public.cricket_token_ledger,public.cricket_betting_markets,public.cricket_virtual_bets FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.cricket_token_accounts,public.cricket_token_ledger,public.cricket_betting_markets,public.cricket_virtual_bets TO service_role;
GRANT USAGE,SELECT ON SEQUENCE public.cricket_token_ledger_id_seq TO service_role;

CREATE OR REPLACE FUNCTION public.cricket_issue_virtual_tokens(
 p_user_id TEXT,p_amount NUMERIC,p_actor_id TEXT,p_idempotency_key TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE new_balance NUMERIC(18,2);
BEGIN
 IF COALESCE(trim(p_user_id),'')='' OR p_amount<=0 OR p_amount<>round(p_amount,2) OR length(p_idempotency_key)<8 THEN RAISE EXCEPTION 'INVALID_VIRTUAL_TOKEN_ISSUE'; END IF;
 IF EXISTS(SELECT 1 FROM public.cricket_token_ledger WHERE idempotency_key=p_idempotency_key) THEN
   SELECT balance INTO new_balance FROM public.cricket_token_accounts WHERE user_id=p_user_id;
   RETURN jsonb_build_object('balance',COALESCE(new_balance,0),'duplicate',true);
 END IF;
 INSERT INTO public.cricket_token_accounts(user_id,balance) VALUES(p_user_id,p_amount)
 ON CONFLICT(user_id) DO UPDATE SET balance=cricket_token_accounts.balance+EXCLUDED.balance,updated_at=NOW()
 RETURNING balance INTO new_balance;
 INSERT INTO public.cricket_token_ledger(user_id,entry_type,amount,idempotency_key,actor_id)
 VALUES(p_user_id,'ISSUE',p_amount,p_idempotency_key,p_actor_id);
 RETURN jsonb_build_object('balance',new_balance,'issued',p_amount,'duplicate',false);
END $$;

CREATE OR REPLACE FUNCTION public.cricket_set_betting_market(
 p_match_id TEXT,p_odds_a NUMERIC,p_odds_b NUMERIC,p_betting_open BOOLEAN,p_actor_id TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE m public.cricket_matches%ROWTYPE; market public.cricket_betting_markets%ROWTYPE;
BEGIN
 SELECT * INTO m FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;
 IF m.status IN ('COMPLETED','ABANDONED') THEN RAISE EXCEPTION 'CRICKET_MATCH_ALREADY_FINISHED'; END IF;
 IF p_odds_a<1 OR p_odds_b<1 OR p_odds_a>1000 OR p_odds_b>1000 THEN RAISE EXCEPTION 'INVALID_CRICKET_ODDS'; END IF;
 INSERT INTO public.cricket_betting_markets(match_id,odds_a,odds_b,betting_open,updated_by,updated_at)
 VALUES(p_match_id,p_odds_a,p_odds_b,p_betting_open,p_actor_id,NOW())
 ON CONFLICT(match_id) DO UPDATE SET odds_a=EXCLUDED.odds_a,odds_b=EXCLUDED.odds_b,
 betting_open=EXCLUDED.betting_open,updated_by=EXCLUDED.updated_by,updated_at=NOW()
 RETURNING * INTO market;
 RETURN jsonb_build_object('market',to_jsonb(market));
END $$;

CREATE OR REPLACE FUNCTION public.cricket_place_virtual_token_bet(
 p_match_id TEXT,p_user_id TEXT,p_selection TEXT,p_stake NUMERIC,p_idempotency_key TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE m public.cricket_matches%ROWTYPE; market public.cricket_betting_markets%ROWTYPE;
 acct public.cricket_token_accounts%ROWTYPE; existing public.cricket_virtual_bets%ROWTYPE;
 selected_odds NUMERIC(10,2); bet public.cricket_virtual_bets%ROWTYPE; next_balance NUMERIC(18,2);
BEGIN
 IF p_selection NOT IN ('A','B') OR p_stake<=0 OR p_stake<>round(p_stake,2) OR length(p_idempotency_key)<8 THEN RAISE EXCEPTION 'INVALID_CRICKET_BET'; END IF;
 SELECT * INTO existing FROM public.cricket_virtual_bets WHERE idempotency_key=p_idempotency_key;
 IF FOUND THEN RETURN jsonb_build_object('bet',to_jsonb(existing),'duplicate',true); END IF;
 SELECT * INTO m FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;
 IF m.status NOT IN ('SCHEDULED','LIVE','INNINGS_BREAK') THEN RAISE EXCEPTION 'CRICKET_BETTING_MATCH_NOT_OPEN'; END IF;
 SELECT * INTO market FROM public.cricket_betting_markets WHERE match_id=p_match_id FOR UPDATE;
 IF NOT FOUND OR NOT market.betting_open THEN RAISE EXCEPTION 'CRICKET_BETTING_CLOSED'; END IF;
 INSERT INTO public.cricket_token_accounts(user_id,balance) VALUES(p_user_id,0) ON CONFLICT(user_id) DO NOTHING;
 SELECT * INTO acct FROM public.cricket_token_accounts WHERE user_id=p_user_id FOR UPDATE;
 IF acct.balance<p_stake THEN RAISE EXCEPTION 'INSUFFICIENT_CRICKET_VIRTUAL_TOKENS'; END IF;
 selected_odds:=CASE WHEN p_selection='A' THEN market.odds_a ELSE market.odds_b END;
 INSERT INTO public.cricket_virtual_bets(match_id,user_id,selection,odds,stake,potential_return,idempotency_key)
 VALUES(p_match_id,p_user_id,p_selection,selected_odds,p_stake,round(p_stake*selected_odds,2),p_idempotency_key)
 RETURNING * INTO bet;
 UPDATE public.cricket_token_accounts SET balance=balance-p_stake,updated_at=NOW() WHERE user_id=p_user_id RETURNING balance INTO next_balance;
 INSERT INTO public.cricket_token_ledger(user_id,match_id,bet_id,entry_type,amount,idempotency_key)
 VALUES(p_user_id,p_match_id,bet.id,'BET_STAKE',-p_stake,'bet-stake:'||bet.id::text);
 RETURN jsonb_build_object('bet',to_jsonb(bet),'balance',next_balance,'duplicate',false);
END $$;

CREATE OR REPLACE FUNCTION public.cricket_settle_virtual_token_bets(
 p_match_id TEXT,p_outcome TEXT,p_actor_id TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE m public.cricket_matches%ROWTYPE; b public.cricket_virtual_bets%ROWTYPE;
 payout NUMERIC(18,2); settled_count INTEGER:=0; won_count INTEGER:=0; lost_count INTEGER:=0; refund_count INTEGER:=0;
BEGIN
 IF p_outcome NOT IN ('A','B','VOID') THEN RAISE EXCEPTION 'INVALID_CRICKET_BET_OUTCOME'; END IF;
 SELECT * INTO m FROM public.cricket_matches WHERE id=p_match_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_MATCH_NOT_FOUND'; END IF;
 IF m.status NOT IN ('COMPLETED','ABANDONED') THEN RAISE EXCEPTION 'CRICKET_MATCH_MUST_BE_COMPLETED_OR_ABANDONED'; END IF;
 UPDATE public.cricket_betting_markets SET betting_open=FALSE,updated_by=p_actor_id,updated_at=NOW() WHERE match_id=p_match_id;
 FOR b IN SELECT * FROM public.cricket_virtual_bets WHERE match_id=p_match_id AND status='OPEN' ORDER BY id FOR UPDATE LOOP
   IF p_outcome='VOID' THEN
     payout:=b.stake;
     UPDATE public.cricket_virtual_bets SET status='REFUNDED',settled_at=NOW() WHERE id=b.id;
     UPDATE public.cricket_token_accounts SET balance=balance+payout,updated_at=NOW() WHERE user_id=b.user_id;
     INSERT INTO public.cricket_token_ledger(user_id,match_id,bet_id,entry_type,amount,idempotency_key,actor_id)
     VALUES(b.user_id,p_match_id,b.id,'BET_REFUND',payout,'bet-refund:'||b.id::text,p_actor_id) ON CONFLICT(idempotency_key) DO NOTHING;
     refund_count:=refund_count+1;
   ELSIF b.selection=p_outcome THEN
     payout:=b.potential_return;
     UPDATE public.cricket_virtual_bets SET status='WON',settled_at=NOW() WHERE id=b.id;
     UPDATE public.cricket_token_accounts SET balance=balance+payout,updated_at=NOW() WHERE user_id=b.user_id;
     INSERT INTO public.cricket_token_ledger(user_id,match_id,bet_id,entry_type,amount,idempotency_key,actor_id)
     VALUES(b.user_id,p_match_id,b.id,'BET_WIN',payout,'bet-win:'||b.id::text,p_actor_id) ON CONFLICT(idempotency_key) DO NOTHING;
     won_count:=won_count+1;
   ELSE
     UPDATE public.cricket_virtual_bets SET status='LOST',settled_at=NOW() WHERE id=b.id;
     lost_count:=lost_count+1;
   END IF;
   settled_count:=settled_count+1;
 END LOOP;
 RETURN jsonb_build_object('settled',settled_count,'won',won_count,'lost',lost_count,'refunded',refund_count,'outcome',p_outcome);
END $$;

REVOKE ALL ON FUNCTION public.cricket_issue_virtual_tokens(TEXT,NUMERIC,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.cricket_set_betting_market(TEXT,NUMERIC,NUMERIC,BOOLEAN,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.cricket_place_virtual_token_bet(TEXT,TEXT,TEXT,NUMERIC,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.cricket_settle_virtual_token_bets(TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_issue_virtual_tokens(TEXT,NUMERIC,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.cricket_set_betting_market(TEXT,NUMERIC,NUMERIC,BOOLEAN,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.cricket_place_virtual_token_bet(TEXT,TEXT,TEXT,NUMERIC,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.cricket_settle_virtual_token_bets(TEXT,TEXT,TEXT) TO service_role;
NOTIFY pgrst,'reload schema';
