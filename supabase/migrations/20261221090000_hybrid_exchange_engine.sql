-- BigDaddy Hybrid Exchange Engine. Apply only after the migration has been reviewed and CI passes.
-- All amounts are rupees with paise precision, consistent with wallets and execute_wallet_transfer.

CREATE TABLE IF NOT EXISTS public.exchange_markets (
  id text PRIMARY KEY,
  sport text NOT NULL CHECK (sport IN ('CRICKET','FOOTBALL')),
  event_id text NOT NULL,
  market_type text NOT NULL DEFAULT 'MATCH_ODDS',
  selection_a text NOT NULL,
  selection_b text NOT NULL,
  status text NOT NULL DEFAULT 'SUSPENDED' CHECK (status IN ('SUSPENDED','OPEN','IN_PLAY','CLOSED','SETTLED')),
  enabled boolean NOT NULL DEFAULT false,
  event_status text NOT NULL DEFAULT 'SCHEDULED',
  sequence bigint NOT NULL DEFAULT 0 CHECK (sequence >= 0),
  max_order_stake numeric(30,0) NOT NULL DEFAULT 10000000 CHECK (max_order_stake > 0),
  max_market_liability numeric(30,0) NOT NULL DEFAULT 50000000 CHECK (max_market_liability > 0),
  last_score_at timestamptz,
  fair_probability_a numeric(9,8) CHECK (fair_probability_a IS NULL OR fair_probability_a > 0 AND fair_probability_a < 1),
  fair_odds_a numeric(10,2),
  fair_odds_b numeric(10,2),
  score_snapshot jsonb,
  fair_odds_updated_at timestamptz,
  created_by text REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  UNIQUE (sport,event_id,market_type),
  CHECK (selection_a <> selection_b)
);

CREATE TABLE IF NOT EXISTS public.exchange_liquidity_providers (
  user_id text PRIMARY KEY REFERENCES public.users(id) ON DELETE RESTRICT,
  display_name text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','SUSPENDED','REJECTED')),
  max_order_stake numeric(30,0) NOT NULL DEFAULT 10000000 CHECK (max_order_stake > 0),
  max_market_liability numeric(30,0) NOT NULL DEFAULT 50000000 CHECK (max_market_liability > 0),
  approved_by text REFERENCES public.users(id),
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.exchange_provider_limits (
  provider_user_id text NOT NULL REFERENCES public.exchange_liquidity_providers(user_id) ON DELETE CASCADE,
  market_id text NOT NULL REFERENCES public.exchange_markets(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT true,
  max_order_stake numeric(30,0) NOT NULL CHECK (max_order_stake > 0),
  max_market_liability numeric(30,0) NOT NULL CHECK (max_market_liability > 0),
  updated_by text REFERENCES public.users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider_user_id,market_id)
);

CREATE TABLE IF NOT EXISTS public.exchange_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  market_id text NOT NULL REFERENCES public.exchange_markets(id) ON DELETE RESTRICT,
  user_id text NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  selection text NOT NULL,
  side text NOT NULL CHECK (side IN ('BACK','LAY')),
  odds numeric(10,2) NOT NULL CHECK (odds >= 1.01 AND odds <= 1000 AND odds = round(odds,2)),
  stake numeric(30,0) NOT NULL CHECK (stake > 0 AND stake = round(stake,2)),
  matched_stake numeric(30,0) NOT NULL DEFAULT 0 CHECK (matched_stake >= 0 AND matched_stake <= stake),
  remaining_stake numeric(30,0) NOT NULL CHECK (remaining_stake >= 0 AND remaining_stake <= stake),
  remaining_reserve numeric(30,0) NOT NULL CHECK (remaining_reserve >= 0),
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','PARTIAL','FILLED','CANCELLED','EXPIRED')),
  liquidity_source text NOT NULL CHECK (liquidity_source IN ('PLAYER','APPROVED_PROVIDER')),
  idempotency_key text NOT NULL,
  sequence bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id,idempotency_key),
  UNIQUE (market_id,sequence)
);

CREATE INDEX IF NOT EXISTS exchange_orders_book_idx
  ON public.exchange_orders (market_id,selection,side,status,odds,sequence)
  WHERE status IN ('OPEN','PARTIAL');
CREATE INDEX IF NOT EXISTS exchange_orders_user_history_idx
  ON public.exchange_orders (user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS exchange_orders_market_status_idx
  ON public.exchange_orders (market_id,status,created_at DESC);

CREATE TABLE IF NOT EXISTS public.exchange_matches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  market_id text NOT NULL REFERENCES public.exchange_markets(id) ON DELETE RESTRICT,
  selection text NOT NULL,
  back_order_id uuid NOT NULL REFERENCES public.exchange_orders(id) ON DELETE RESTRICT,
  lay_order_id uuid NOT NULL REFERENCES public.exchange_orders(id) ON DELETE RESTRICT,
  back_user_id text NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  lay_user_id text NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  odds numeric(10,2) NOT NULL CHECK (odds >= 1.01 AND odds <= 1000),
  stake numeric(30,0) NOT NULL CHECK (stake > 0 AND stake = round(stake,2)),
  lay_liability numeric(30,0) NOT NULL CHECK (lay_liability >= 0 AND lay_liability = round(lay_liability,2)),
  sequence bigint NOT NULL,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','SETTLED','VOID')),
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  UNIQUE (market_id,sequence)
);
CREATE INDEX IF NOT EXISTS exchange_matches_market_status_idx
  ON public.exchange_matches (market_id,status,sequence);
CREATE INDEX IF NOT EXISTS exchange_matches_back_user_idx
  ON public.exchange_matches (back_user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS exchange_matches_lay_user_idx
  ON public.exchange_matches (lay_user_id,created_at DESC);

CREATE TABLE IF NOT EXISTS public.exchange_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  market_id text NOT NULL REFERENCES public.exchange_markets(id) ON DELETE RESTRICT,
  sequence bigint NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (market_id,sequence)
);
CREATE INDEX IF NOT EXISTS exchange_events_market_cursor_idx
  ON public.exchange_events (market_id,sequence DESC);

CREATE TABLE IF NOT EXISTS public.exchange_settlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  market_id text NOT NULL REFERENCES public.exchange_markets(id) ON DELETE RESTRICT,
  outcome text NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  actor_id text NOT NULL REFERENCES public.users(id),
  matched_count integer NOT NULL DEFAULT 0,
  refunded_orders integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (market_id)
);

CREATE TABLE IF NOT EXISTS public.exchange_audit_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  market_id text REFERENCES public.exchange_markets(id) ON DELETE RESTRICT,
  actor_id text REFERENCES public.users(id),
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS exchange_audit_market_idx
  ON public.exchange_audit_logs (market_id,created_at DESC);

ALTER TABLE public.exchange_markets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exchange_liquidity_providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exchange_provider_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exchange_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exchange_matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exchange_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exchange_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exchange_audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.exchange_markets,public.exchange_liquidity_providers,public.exchange_provider_limits,
  public.exchange_orders,public.exchange_matches,public.exchange_events,public.exchange_settlements,
  public.exchange_audit_logs FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.exchange_markets,public.exchange_liquidity_providers,
  public.exchange_provider_limits,public.exchange_orders,public.exchange_matches TO service_role;
GRANT SELECT,INSERT ON public.exchange_events,public.exchange_settlements,public.exchange_audit_logs TO service_role;
GRANT USAGE,SELECT ON SEQUENCE public.exchange_events_id_seq,public.exchange_audit_logs_id_seq TO service_role;

CREATE OR REPLACE FUNCTION public.exchange_place_order(
  p_market_id text,p_user_id text,p_selection text,p_side text,p_odds numeric,p_stake numeric,p_idempotency_key text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  v_market public.exchange_markets%ROWTYPE;
  v_existing public.exchange_orders%ROWTYPE;
  v_existing_matches jsonb;
  v_incoming public.exchange_orders%ROWTYPE;
  v_resting public.exchange_orders%ROWTYPE;
  v_provider public.exchange_liquidity_providers%ROWTYPE;
  v_provider_limit public.exchange_provider_limits%ROWTYPE;
  v_player public.wallets%ROWTYPE;
  v_escrow public.wallets%ROWTYPE;
  v_source text:='PLAYER';
  v_stake_paise numeric(30,0);
  v_reserve numeric(30,0);
  v_remaining numeric(30,0);
  v_remaining_reserve numeric(30,0);
  v_fill numeric(30,0);
  v_execution_odds numeric(10,2);
  v_lay_limit numeric(10,2);
  v_lay_liability numeric(30,0);
  v_lay_limit_liability numeric(30,0);
  v_release numeric(30,0);
  v_sequence bigint;
  v_matches jsonb:='[]'::jsonb;
  v_match_id uuid;
  v_now timestamptz:=now();
  v_provider_exposure numeric(30,0);
  v_market_exposure numeric(30,0);
  v_limit_order numeric(30,0);
  v_limit_liability numeric(30,0);
  v_transfer jsonb;
BEGIN
  IF COALESCE(btrim(p_user_id),'')='' OR COALESCE(btrim(p_market_id),'')='' OR
     p_selection IS NULL OR p_side NOT IN ('BACK','LAY') OR
     p_odds IS NULL OR p_odds<1.01 OR p_odds>1000 OR p_odds<>round(p_odds,2) OR
     p_stake IS NULL OR p_stake<=0 OR p_stake<>round(p_stake,2) OR
     COALESCE(length(btrim(p_idempotency_key)),0)<8 OR length(p_idempotency_key)>180 THEN
    RAISE EXCEPTION 'INVALID_EXCHANGE_ORDER';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('EXCHANGE_ORDER:'||p_user_id||':'||p_idempotency_key,0));
  SELECT * INTO v_existing FROM public.exchange_orders
   WHERE user_id=p_user_id AND idempotency_key=p_idempotency_key;
  IF FOUND THEN
    IF v_existing.market_id IS DISTINCT FROM p_market_id OR v_existing.selection IS DISTINCT FROM p_selection OR
       v_existing.side IS DISTINCT FROM p_side OR v_existing.odds IS DISTINCT FROM p_odds OR
       v_existing.stake IS DISTINCT FROM round(p_stake*100,0) THEN
      RAISE EXCEPTION 'EXCHANGE_IDEMPOTENCY_KEY_REUSED';
    END IF;
    SELECT COALESCE(jsonb_agg(to_jsonb(m) ORDER BY m.sequence),'[]'::jsonb) INTO v_existing_matches
      FROM public.exchange_matches m WHERE m.back_order_id=v_existing.id OR m.lay_order_id=v_existing.id;
    RETURN jsonb_build_object('order',to_jsonb(v_existing),'matches',v_existing_matches,'duplicate',true);
  END IF;

  SELECT * INTO v_market FROM public.exchange_markets WHERE id=p_market_id FOR UPDATE;
  IF NOT FOUND OR NOT v_market.enabled OR v_market.status NOT IN ('OPEN','IN_PLAY') THEN RAISE EXCEPTION 'EXCHANGE_MARKET_CLOSED'; END IF;
  IF v_market.sport='CRICKET' AND EXISTS(
    SELECT 1 FROM public.cricket_matches cm WHERE cm.id::text=v_market.event_id
      AND upper(COALESCE(cm.status,'')) IN ('COMPLETED','FINISHED','ABANDONED','CANCELLED','NO_RESULT')
  ) THEN
    v_market.sequence:=v_market.sequence+1;
    UPDATE public.exchange_markets SET status='SUSPENDED',enabled=false,sequence=v_market.sequence,updated_at=now()
     WHERE id=p_market_id;
    INSERT INTO public.exchange_events(market_id,sequence,event_type,payload)
     VALUES(p_market_id,v_market.sequence,'MARKET_SUSPENDED_EVENT_CLOSED',jsonb_build_object('reason','EXCHANGE_EVENT_CLOSED'));
    INSERT INTO public.exchange_audit_logs(market_id,actor_id,action,entity_type,entity_id,details)
     VALUES(p_market_id,p_user_id,'MARKET_AUTO_SUSPENDED','MARKET',p_market_id,jsonb_build_object('reason','EXCHANGE_EVENT_CLOSED'));
    RETURN jsonb_build_object('error','EXCHANGE_EVENT_CLOSED','marketSequence',v_market.sequence);
  END IF;
  IF v_market.sport='CRICKET' AND v_market.event_status IN ('LIVE','INNINGS_BREAK') AND
     (v_market.last_score_at IS NULL OR v_market.last_score_at<now()-interval '20 seconds') THEN
    v_market.sequence:=v_market.sequence+1;
    UPDATE public.exchange_markets SET status='SUSPENDED',enabled=false,sequence=v_market.sequence,updated_at=now()
     WHERE id=p_market_id;
    INSERT INTO public.exchange_events(market_id,sequence,event_type,payload)
     VALUES(p_market_id,v_market.sequence,'MARKET_SUSPENDED_STALE_SCORE',jsonb_build_object('reason','EXCHANGE_SCORE_FEED_STALE'));
    INSERT INTO public.exchange_audit_logs(market_id,actor_id,action,entity_type,entity_id,details)
     VALUES(p_market_id,p_user_id,'MARKET_AUTO_SUSPENDED','MARKET',p_market_id,jsonb_build_object('reason','EXCHANGE_SCORE_FEED_STALE'));
    RETURN jsonb_build_object('error','EXCHANGE_SCORE_FEED_STALE','marketSequence',v_market.sequence);
  END IF;
  IF p_selection NOT IN (v_market.selection_a,v_market.selection_b) THEN RAISE EXCEPTION 'INVALID_EXCHANGE_SELECTION'; END IF;
  v_stake_paise:=round(p_stake*100,0);
  IF v_stake_paise<=0 THEN RAISE EXCEPTION 'INVALID_EXCHANGE_STAKE'; END IF;
  IF v_stake_paise>v_market.max_order_stake THEN RAISE EXCEPTION 'EXCHANGE_ORDER_LIMIT_EXCEEDED'; END IF;

  SELECT * INTO v_provider FROM public.exchange_liquidity_providers WHERE user_id=p_user_id FOR UPDATE;
  IF FOUND AND v_provider.status='APPROVED' THEN
    v_source:='APPROVED_PROVIDER';
    v_limit_order:=v_provider.max_order_stake;
    v_limit_liability:=v_provider.max_market_liability;
    SELECT * INTO v_provider_limit FROM public.exchange_provider_limits
     WHERE provider_user_id=p_user_id AND market_id=p_market_id AND enabled=true FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'EXCHANGE_PROVIDER_MARKET_NOT_ENABLED'; END IF;
    v_limit_order:=LEAST(v_limit_order,v_provider_limit.max_order_stake);
    v_limit_liability:=LEAST(v_limit_liability,v_provider_limit.max_market_liability);
    IF p_stake>v_limit_order THEN RAISE EXCEPTION 'EXCHANGE_PROVIDER_ORDER_LIMIT_EXCEEDED'; END IF;
    SELECT COALESCE(SUM(remaining_reserve),0) INTO v_provider_exposure
      FROM public.exchange_orders
     WHERE market_id=p_market_id AND user_id=p_user_id AND status IN ('OPEN','PARTIAL');
    SELECT v_provider_exposure+COALESCE(SUM(lay_liability),0)+COALESCE((SELECT SUM(stake) FROM public.exchange_matches WHERE market_id=p_market_id AND status='OPEN' AND back_user_id=p_user_id),0)
      INTO v_provider_exposure FROM public.exchange_matches WHERE market_id=p_market_id AND status='OPEN' AND lay_user_id=p_user_id;
    IF v_provider_exposure>v_limit_liability THEN RAISE EXCEPTION 'EXCHANGE_PROVIDER_LIABILITY_LIMIT_EXCEEDED'; END IF;
  END IF;

  v_reserve:=CASE WHEN p_side='BACK' THEN v_stake_paise ELSE ceil(v_stake_paise*(p_odds-1)) END;
  IF v_reserve<=0 THEN RAISE EXCEPTION 'EXCHANGE_STAKE_TOO_SMALL_FOR_LAY_ODDS'; END IF;
  v_remaining:=v_stake_paise;
  v_remaining_reserve:=v_reserve;
  SELECT * INTO v_player FROM public.wallets WHERE user_id=p_user_id AND wallet_type='PLAYER';
  IF NOT FOUND THEN RAISE EXCEPTION 'EXCHANGE_MAIN_WALLET_NOT_FOUND'; END IF;
  SELECT * INTO v_escrow FROM public.wallets WHERE id='wallet-system-escrow' AND wallet_type='ESCROW';
  IF NOT FOUND THEN RAISE EXCEPTION 'EXCHANGE_ESCROW_WALLET_NOT_FOUND'; END IF;
  IF v_player.balance<v_reserve THEN RAISE EXCEPTION 'INSUFFICIENT_MAIN_WALLET_BALANCE'; END IF;

  v_market.sequence:=v_market.sequence+1;
  INSERT INTO public.exchange_orders(
    market_id,user_id,selection,side,odds,stake,remaining_stake,remaining_reserve,
    status,liquidity_source,idempotency_key,sequence,created_at,updated_at
  ) VALUES (
    p_market_id,p_user_id,p_selection,p_side,p_odds,v_stake_paise,v_stake_paise,v_reserve,
    'OPEN',v_source,p_idempotency_key,v_market.sequence,v_now,v_now
  ) RETURNING * INTO v_incoming;

  v_transfer:=public.execute_wallet_transfer(
    'exchange-lock-'||v_incoming.id::text,'EXCHANGE_LOCK_'||v_incoming.id::text,'BET_ESCROW_LOCK',
    v_reserve,v_player.id,v_escrow.id,
    jsonb_build_object('exchange_market_id',p_market_id,'exchange_order_id',v_incoming.id,'exchange_user_id',p_user_id,'side',p_side),
    v_now,'led-exchange-lock-debit-'||v_incoming.id::text,'Exchange order reserve from Main Wallet',
    'led-exchange-lock-credit-'||v_incoming.id::text,'Exchange order reserve to shared escrow'
  );

  FOR v_resting IN
    SELECT * FROM public.exchange_orders
     WHERE market_id=p_market_id AND selection=p_selection AND side<>p_side
       AND status IN ('OPEN','PARTIAL') AND remaining_stake>0 AND id<>v_incoming.id AND user_id<>p_user_id
     ORDER BY
       CASE WHEN p_side='BACK' THEN odds END DESC,
       CASE WHEN p_side='LAY' THEN odds END ASC,
       sequence ASC
     FOR UPDATE
  LOOP
    EXIT WHEN v_remaining<=0;
    IF p_side='BACK' THEN
      -- A Back limit is its minimum acceptable price; a Lay limit is its maximum.
      IF p_odds>v_resting.odds THEN CONTINUE; END IF;
      v_execution_odds:=v_resting.odds;
      v_lay_limit:=v_resting.odds;
    ELSE
      IF v_resting.odds>p_odds THEN CONTINUE; END IF;
      v_execution_odds:=v_resting.odds;
      v_lay_limit:=p_odds;
    END IF;
    v_fill:=LEAST(v_remaining,v_resting.remaining_stake);
    IF v_fill<=0 THEN CONTINUE; END IF;
    v_lay_liability:=ceil(v_fill*(v_execution_odds-1));
    IF p_side='BACK' THEN
      v_lay_limit_liability:=v_resting.remaining_reserve-ceil((v_resting.remaining_stake-v_fill)*(v_lay_limit-1));
    ELSE
      v_lay_limit_liability:=v_remaining_reserve-ceil((v_remaining-v_fill)*(v_lay_limit-1));
    END IF;
    -- Do not split a tiny Lay order if paise rounding would leave its remainder under-reserved.
    IF v_lay_limit_liability<v_lay_liability THEN CONTINUE; END IF;
    v_release:=GREATEST(0,v_lay_limit_liability-v_lay_liability);

    v_market.sequence:=v_market.sequence+1;
    v_match_id:=gen_random_uuid();
    INSERT INTO public.exchange_matches(
      id,market_id,selection,back_order_id,lay_order_id,back_user_id,lay_user_id,
      odds,stake,lay_liability,sequence,status,created_at
    ) VALUES (
      v_match_id,p_market_id,p_selection,
      CASE WHEN p_side='BACK' THEN v_incoming.id ELSE v_resting.id END,
      CASE WHEN p_side='LAY' THEN v_incoming.id ELSE v_resting.id END,
      CASE WHEN p_side='BACK' THEN p_user_id ELSE v_resting.user_id END,
      CASE WHEN p_side='LAY' THEN p_user_id ELSE v_resting.user_id END,
      v_execution_odds,v_fill,v_lay_liability,v_market.sequence,'OPEN',v_now
    );

    UPDATE public.exchange_orders SET
      matched_stake=matched_stake+v_fill,
      remaining_stake=remaining_stake-v_fill,
      remaining_reserve=remaining_reserve-
        CASE WHEN side='BACK' THEN v_fill ELSE v_lay_limit_liability END,
      status=CASE WHEN remaining_stake-v_fill=0 THEN 'FILLED' ELSE 'PARTIAL' END,
      updated_at=v_now
     WHERE id=v_resting.id;

    v_remaining:=v_remaining-v_fill;
    v_remaining_reserve:=v_remaining_reserve-
      CASE WHEN p_side='BACK' THEN v_fill ELSE v_lay_limit_liability END;
    IF v_remaining_reserve<0 THEN RAISE EXCEPTION 'EXCHANGE_RESERVE_UNDERFLOW'; END IF;

    IF v_release>0 THEN
      v_transfer:=public.execute_wallet_transfer(
        'exchange-price-improvement-'||v_match_id::text,'EXCHANGE_PRICE_IMPROVEMENT_'||v_match_id::text,
        'BET_ESCROW_REFUND',v_release,v_escrow.id,
        CASE WHEN p_side='LAY' THEN v_player.id ELSE
          (SELECT id FROM public.wallets WHERE user_id=v_resting.user_id AND wallet_type='PLAYER') END,
        jsonb_build_object('exchange_match_id',v_match_id,'reason','LAY_PRICE_IMPROVEMENT'),
        v_now,'led-exchange-price-improvement-debit-'||v_match_id::text,
        'Exchange lay price improvement from escrow',
        'led-exchange-price-improvement-credit-'||v_match_id::text,
        'Exchange lay price improvement to Main Wallet'
      );
    END IF;

    INSERT INTO public.exchange_events(market_id,sequence,event_type,payload,created_at)
    VALUES (p_market_id,v_market.sequence,'TRADE_MATCHED',
      jsonb_build_object('matchId',v_match_id,'selection',p_selection,'odds',v_execution_odds,
        'stake',v_fill,'backOrderId',CASE WHEN p_side='BACK' THEN v_incoming.id ELSE v_resting.id END,
        'layOrderId',CASE WHEN p_side='LAY' THEN v_incoming.id ELSE v_resting.id END),v_now);
    v_matches:=v_matches||jsonb_build_array(jsonb_build_object(
      'id',v_match_id,'selection',p_selection,'odds',v_execution_odds,'stake',v_fill,
      'layLiability',v_lay_liability,'sequence',v_market.sequence
    ));
  END LOOP;

  UPDATE public.exchange_orders SET
    matched_stake=matched_stake+(v_stake_paise-v_remaining),
    remaining_stake=v_remaining,remaining_reserve=v_remaining_reserve,
    status=CASE WHEN v_remaining=0 THEN 'FILLED' WHEN v_remaining<v_stake_paise THEN 'PARTIAL' ELSE 'OPEN' END,
    updated_at=v_now
   WHERE id=v_incoming.id RETURNING * INTO v_incoming;

  v_market.sequence:=v_market.sequence+1;
  UPDATE public.exchange_markets SET sequence=v_market.sequence,updated_at=v_now WHERE id=p_market_id;
  INSERT INTO public.exchange_events(market_id,sequence,event_type,payload,created_at)
  VALUES(p_market_id,v_market.sequence,'ORDER_UPDATED',
    jsonb_build_object('orderId',v_incoming.id,'status',v_incoming.status,'remainingStake',v_incoming.remaining_stake),v_now);
  INSERT INTO public.exchange_audit_logs(market_id,actor_id,action,entity_type,entity_id,details,created_at)
  VALUES(p_market_id,p_user_id,'ORDER_PLACED','ORDER',v_incoming.id::text,
    jsonb_build_object('side',p_side,'selection',p_selection,'odds',p_odds,'stake',p_stake,'liquiditySource',v_source),v_now);

  SELECT COALESCE((SELECT SUM(remaining_reserve) FROM public.exchange_orders
      WHERE market_id=p_market_id AND status IN ('OPEN','PARTIAL')),0)
    +COALESCE((SELECT SUM(GREATEST(stake,lay_liability)) FROM public.exchange_matches
      WHERE market_id=p_market_id AND status='OPEN'),0)
    INTO v_market_exposure;
  IF v_market_exposure>v_market.max_market_liability THEN RAISE EXCEPTION 'EXCHANGE_MARKET_LIABILITY_LIMIT_EXCEEDED'; END IF;

  IF v_source='APPROVED_PROVIDER' THEN
    SELECT COALESCE(SUM(remaining_reserve),0) INTO v_provider_exposure
      FROM public.exchange_orders WHERE market_id=p_market_id AND user_id=p_user_id AND status IN ('OPEN','PARTIAL');
    SELECT v_provider_exposure+COALESCE(SUM(lay_liability),0)+COALESCE((SELECT SUM(stake) FROM public.exchange_matches WHERE market_id=p_market_id AND status='OPEN' AND back_user_id=p_user_id),0)
      INTO v_provider_exposure FROM public.exchange_matches WHERE market_id=p_market_id AND status='OPEN' AND lay_user_id=p_user_id;
    IF v_provider_exposure>v_limit_liability THEN RAISE EXCEPTION 'EXCHANGE_PROVIDER_LIABILITY_LIMIT_EXCEEDED'; END IF;
  END IF;

  RETURN jsonb_build_object('order',to_jsonb(v_incoming),'matches',v_matches,'duplicate',false,
    'marketSequence',v_market.sequence,'reservedAmount',v_reserve,'remainingReserve',v_remaining_reserve);
END $$;

CREATE OR REPLACE FUNCTION public.exchange_cancel_order(
  p_order_id uuid,p_actor_user_id text,p_idempotency_key text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  v_order public.exchange_orders%ROWTYPE;
  v_market public.exchange_markets%ROWTYPE;
  v_wallet public.wallets%ROWTYPE;
  v_escrow public.wallets%ROWTYPE;
  v_transfer jsonb;
  v_sequence bigint;
  v_released numeric(30,0);
  v_now timestamptz:=now();
BEGIN
  IF COALESCE(length(btrim(p_idempotency_key)),0)<8 THEN RAISE EXCEPTION 'INVALID_EXCHANGE_IDEMPOTENCY_KEY'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('EXCHANGE_CANCEL:'||p_order_id::text||':'||p_idempotency_key,0));
  SELECT * INTO v_order FROM public.exchange_orders WHERE id=p_order_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'EXCHANGE_ORDER_NOT_FOUND'; END IF;
  SELECT * INTO v_market FROM public.exchange_markets WHERE id=v_order.market_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'EXCHANGE_MARKET_NOT_FOUND'; END IF;
  SELECT * INTO v_order FROM public.exchange_orders WHERE id=p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'EXCHANGE_ORDER_NOT_FOUND'; END IF;
  IF v_order.user_id<>p_actor_user_id THEN RAISE EXCEPTION 'EXCHANGE_ORDER_NOT_OWNED'; END IF;
  IF v_order.status NOT IN ('OPEN','PARTIAL') THEN
    RETURN jsonb_build_object('order',to_jsonb(v_order),'releasedAmount',0,'duplicate',true);
  END IF;
  IF v_order.remaining_reserve>0 THEN
    SELECT * INTO v_wallet FROM public.wallets WHERE user_id=v_order.user_id AND wallet_type='PLAYER';
    SELECT * INTO v_escrow FROM public.wallets WHERE id='wallet-system-escrow' AND wallet_type='ESCROW';
    IF NOT FOUND THEN RAISE EXCEPTION 'EXCHANGE_ESCROW_WALLET_NOT_FOUND'; END IF;
    v_transfer:=public.execute_wallet_transfer(
      'exchange-cancel-'||v_order.id::text||'-'||md5(p_idempotency_key),
      'EXCHANGE_CANCEL_'||v_order.id::text||'_'||md5(p_idempotency_key),
      'BET_ESCROW_REFUND',v_order.remaining_reserve,v_escrow.id,v_wallet.id,
      jsonb_build_object('exchange_order_id',v_order.id,'reason','USER_CANCEL'),
      v_now,'led-exchange-cancel-debit-'||v_order.id::text||'-'||md5(p_idempotency_key),
      'Unmatched exchange reserve returned from escrow',
      'led-exchange-cancel-credit-'||v_order.id::text||'-'||md5(p_idempotency_key),
      'Unmatched exchange reserve returned to Main Wallet'
    );
  END IF;
  v_released:=v_order.remaining_reserve;
  UPDATE public.exchange_orders SET status='CANCELLED',remaining_stake=0,remaining_reserve=0,updated_at=v_now
   WHERE id=v_order.id RETURNING * INTO v_order;
  UPDATE public.exchange_markets SET sequence=sequence+1,updated_at=v_now WHERE id=v_order.market_id RETURNING sequence INTO v_sequence;
  INSERT INTO public.exchange_events(market_id,sequence,event_type,payload,created_at)
  SELECT v_order.market_id,v_sequence,'ORDER_CANCELLED',
    jsonb_build_object('orderId',v_order.id,'userId',v_order.user_id),v_now;
  INSERT INTO public.exchange_audit_logs(market_id,actor_id,action,entity_type,entity_id,details,created_at)
  VALUES(v_order.market_id,p_actor_user_id,'ORDER_CANCELLED','ORDER',v_order.id::text,
    jsonb_build_object('releasedAmount',v_released),v_now);
  RETURN jsonb_build_object('order',to_jsonb(v_order),'releasedAmount',v_released,'marketSequence',v_sequence,'duplicate',false);
END $$;

CREATE OR REPLACE FUNCTION public.exchange_update_fair_odds(
  p_market_id text,p_probability_a numeric,p_fair_odds_a numeric,p_fair_odds_b numeric,
  p_score_snapshot jsonb,p_updated_at timestamptz
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_market public.exchange_markets%ROWTYPE; v_now timestamptz:=now();
BEGIN
  IF p_probability_a IS NULL OR p_probability_a<=0 OR p_probability_a>=1 OR
     p_fair_odds_a IS NULL OR p_fair_odds_a<1.01 OR p_fair_odds_a>1000 OR
     p_fair_odds_b IS NULL OR p_fair_odds_b<1.01 OR p_fair_odds_b>1000 OR
     p_score_snapshot IS NULL OR p_updated_at IS NULL THEN
    RAISE EXCEPTION 'INVALID_EXCHANGE_FAIR_ODDS';
  END IF;
  SELECT * INTO v_market FROM public.exchange_markets WHERE id=p_market_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'EXCHANGE_MARKET_NOT_FOUND'; END IF;
  IF v_market.status='SETTLED' THEN RAISE EXCEPTION 'EXCHANGE_MARKET_ALREADY_SETTLED'; END IF;
  IF v_market.last_score_at IS NOT NULL AND p_updated_at<v_market.last_score_at THEN
    RETURN to_jsonb(v_market)||jsonb_build_object('staleUpdateIgnored',true);
  END IF;
  UPDATE public.exchange_markets SET fair_probability_a=p_probability_a,fair_odds_a=p_fair_odds_a,
    fair_odds_b=p_fair_odds_b,score_snapshot=p_score_snapshot,last_score_at=p_updated_at,
    event_status=upper(COALESCE(p_score_snapshot->>'status',event_status)),fair_odds_updated_at=v_now,
    status=CASE WHEN enabled AND p_score_snapshot->>'status'='LIVE' AND status IN ('OPEN','SUSPENDED') THEN 'IN_PLAY' ELSE status END,
    sequence=sequence+1,updated_at=v_now
   WHERE id=p_market_id RETURNING * INTO v_market;
  INSERT INTO public.exchange_events(market_id,sequence,event_type,payload,created_at)
  VALUES(p_market_id,v_market.sequence,'FAIR_ODDS_UPDATED',
    jsonb_build_object('probabilityA',p_probability_a,'fairOddsA',p_fair_odds_a,'fairOddsB',p_fair_odds_b,
      'scoreSnapshot',p_score_snapshot,'updatedAt',p_updated_at),v_now);
  RETURN to_jsonb(v_market);
END $$;

CREATE OR REPLACE FUNCTION public.exchange_configure_market(
  p_market_id text,p_enabled boolean,p_status text,p_actor_id text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_market public.exchange_markets%ROWTYPE; v_now timestamptz:=now();
BEGIN
  IF p_status NOT IN ('OPEN','SUSPENDED') OR (COALESCE(p_enabled,false)=false AND p_status<>'SUSPENDED') THEN
    RAISE EXCEPTION 'INVALID_EXCHANGE_MARKET_CONFIGURATION';
  END IF;
  SELECT * INTO v_market FROM public.exchange_markets WHERE id=p_market_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'EXCHANGE_MARKET_NOT_FOUND'; END IF;
  IF v_market.status='SETTLED' THEN RAISE EXCEPTION 'EXCHANGE_MARKET_ALREADY_SETTLED'; END IF;
  IF p_enabled AND p_status='OPEN' AND v_market.sport='CRICKET' AND v_market.event_status IN ('LIVE','INNINGS_BREAK') AND
     (v_market.last_score_at IS NULL OR v_market.last_score_at<now()-interval '20 seconds') THEN
    RAISE EXCEPTION 'EXCHANGE_SCORE_FEED_STALE';
  END IF;
  UPDATE public.exchange_markets SET enabled=COALESCE(p_enabled,false),status=p_status,
    sequence=sequence+1,updated_at=v_now WHERE id=p_market_id RETURNING * INTO v_market;
  INSERT INTO public.exchange_events(market_id,sequence,event_type,payload,created_at)
  VALUES(p_market_id,v_market.sequence,'MARKET_CONFIGURED',jsonb_build_object('enabled',v_market.enabled,'status',v_market.status),v_now);
  INSERT INTO public.exchange_audit_logs(market_id,actor_id,action,entity_type,entity_id,details,created_at)
  VALUES(p_market_id,p_actor_id,'MARKET_CONFIGURED','MARKET',p_market_id,
    jsonb_build_object('enabled',v_market.enabled,'status',v_market.status),v_now);
  RETURN to_jsonb(v_market);
END $$;

CREATE OR REPLACE FUNCTION public.exchange_set_market_status(
  p_market_id text,p_status text,p_actor_id text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_market public.exchange_markets%ROWTYPE; v_now timestamptz:=now();
BEGIN
  IF p_status NOT IN ('SUSPENDED','OPEN','IN_PLAY','CLOSED') THEN RAISE EXCEPTION 'INVALID_EXCHANGE_MARKET_STATUS'; END IF;
  SELECT * INTO v_market FROM public.exchange_markets WHERE id=p_market_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'EXCHANGE_MARKET_NOT_FOUND'; END IF;
  IF v_market.status='SETTLED' THEN RAISE EXCEPTION 'EXCHANGE_MARKET_ALREADY_SETTLED'; END IF;
  IF p_status IN ('OPEN','IN_PLAY') AND v_market.sport='CRICKET' AND v_market.event_status IN ('LIVE','INNINGS_BREAK') AND
     (v_market.last_score_at IS NULL OR v_market.last_score_at<now()-interval '20 seconds') THEN
    RAISE EXCEPTION 'EXCHANGE_SCORE_FEED_STALE';
  END IF;
  UPDATE public.exchange_markets SET status=p_status,
    enabled=CASE WHEN p_status IN ('OPEN','IN_PLAY') THEN true ELSE false END,
    sequence=sequence+1,updated_at=v_now
   WHERE id=p_market_id RETURNING * INTO v_market;
  INSERT INTO public.exchange_events(market_id,sequence,event_type,payload,created_at)
  VALUES(p_market_id,v_market.sequence,'MARKET_STATUS_CHANGED',jsonb_build_object('status',p_status),v_now);
  INSERT INTO public.exchange_audit_logs(market_id,actor_id,action,entity_type,entity_id,details,created_at)
  VALUES(p_market_id,p_actor_id,'MARKET_STATUS_CHANGED','MARKET',p_market_id,jsonb_build_object('status',p_status),v_now);
  RETURN to_jsonb(v_market);
END $$;

CREATE OR REPLACE FUNCTION public.exchange_upsert_provider(
  p_user_id text,p_display_name text,p_status text,p_max_order_stake numeric,p_max_market_liability numeric,p_actor_id text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_provider public.exchange_liquidity_providers%ROWTYPE; v_now timestamptz:=now();
BEGIN
  IF COALESCE(btrim(p_user_id),'')='' OR COALESCE(btrim(p_display_name),'')='' OR length(p_display_name)>120 OR
     p_status NOT IN ('PENDING','APPROVED','SUSPENDED','REJECTED') OR
     p_max_order_stake IS NULL OR p_max_order_stake<=0 OR p_max_order_stake<>trunc(p_max_order_stake) OR
     p_max_market_liability IS NULL OR p_max_market_liability<=0 OR p_max_market_liability<>trunc(p_max_market_liability) THEN
    RAISE EXCEPTION 'INVALID_EXCHANGE_PROVIDER';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.wallets WHERE user_id=p_user_id AND wallet_type='PLAYER') THEN
    RAISE EXCEPTION 'EXCHANGE_PROVIDER_MAIN_WALLET_REQUIRED';
  END IF;
  INSERT INTO public.exchange_liquidity_providers(user_id,display_name,status,max_order_stake,max_market_liability,
    approved_by,approved_at,created_at,updated_at)
  VALUES(p_user_id,p_display_name,p_status,p_max_order_stake,p_max_market_liability,
    CASE WHEN p_status='APPROVED' THEN p_actor_id ELSE NULL END,
    CASE WHEN p_status='APPROVED' THEN v_now ELSE NULL END,v_now,v_now)
  ON CONFLICT(user_id) DO UPDATE SET display_name=EXCLUDED.display_name,status=EXCLUDED.status,
    max_order_stake=EXCLUDED.max_order_stake,max_market_liability=EXCLUDED.max_market_liability,
    approved_by=EXCLUDED.approved_by,approved_at=EXCLUDED.approved_at,updated_at=v_now
  RETURNING * INTO v_provider;
  INSERT INTO public.exchange_audit_logs(actor_id,action,entity_type,entity_id,details,created_at)
  VALUES(p_actor_id,'LIQUIDITY_PROVIDER_UPDATED','LIQUIDITY_PROVIDER',p_user_id,
    jsonb_build_object('status',p_status,'maxOrderStake',p_max_order_stake,'maxMarketLiability',p_max_market_liability),v_now);
  RETURN to_jsonb(v_provider);
END $$;

CREATE OR REPLACE FUNCTION public.exchange_upsert_provider_limit(
  p_provider_user_id text,p_market_id text,p_enabled boolean,p_max_order_stake numeric,
  p_max_market_liability numeric,p_actor_id text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_limit public.exchange_provider_limits%ROWTYPE; v_now timestamptz:=now();
BEGIN
  IF p_max_order_stake IS NULL OR p_max_order_stake<=0 OR p_max_order_stake<>trunc(p_max_order_stake) OR
     p_max_market_liability IS NULL OR p_max_market_liability<=0 OR p_max_market_liability<>trunc(p_max_market_liability) THEN
    RAISE EXCEPTION 'INVALID_EXCHANGE_PROVIDER_MARKET_LIMIT';
  END IF;
  INSERT INTO public.exchange_provider_limits(provider_user_id,market_id,enabled,max_order_stake,max_market_liability,updated_by,updated_at)
  VALUES(p_provider_user_id,p_market_id,COALESCE(p_enabled,true),p_max_order_stake,p_max_market_liability,p_actor_id,v_now)
  ON CONFLICT(provider_user_id,market_id) DO UPDATE SET enabled=EXCLUDED.enabled,
    max_order_stake=EXCLUDED.max_order_stake,max_market_liability=EXCLUDED.max_market_liability,
    updated_by=p_actor_id,updated_at=v_now
  RETURNING * INTO v_limit;
  INSERT INTO public.exchange_audit_logs(market_id,actor_id,action,entity_type,entity_id,details,created_at)
  VALUES(p_market_id,p_actor_id,'LIQUIDITY_PROVIDER_MARKET_LIMIT_UPDATED','PROVIDER_LIMIT',
    p_provider_user_id,jsonb_build_object('enabled',p_enabled,'maxOrderStake',p_max_order_stake,
      'maxMarketLiability',p_max_market_liability),v_now);
  RETURN to_jsonb(v_limit);
END $$;

CREATE OR REPLACE FUNCTION public.exchange_settle_market(
  p_market_id text,p_outcome text,p_actor_id text,p_idempotency_key text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  v_market public.exchange_markets%ROWTYPE;
  v_existing_settlement public.exchange_settlements%ROWTYPE;
  v_order public.exchange_orders%ROWTYPE;
  v_match public.exchange_matches%ROWTYPE;
  v_back_wallet public.wallets%ROWTYPE;
  v_lay_wallet public.wallets%ROWTYPE;
  v_escrow public.wallets%ROWTYPE;
  v_transfer jsonb;
  v_amount numeric(30,0);
  v_matched integer:=0;
  v_refunded integer:=0;
  v_settlement_id uuid:=gen_random_uuid();
  v_now timestamptz:=now();
BEGIN
  IF COALESCE(length(btrim(p_idempotency_key)),0)<8 OR length(p_idempotency_key)>180 THEN
    RAISE EXCEPTION 'INVALID_EXCHANGE_SETTLEMENT_KEY';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('EXCHANGE_SETTLE:'||p_market_id,0));
  SELECT * INTO v_market FROM public.exchange_markets WHERE id=p_market_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'EXCHANGE_MARKET_NOT_FOUND'; END IF;
  IF p_outcome NOT IN (v_market.selection_a,v_market.selection_b,'VOID') THEN RAISE EXCEPTION 'INVALID_EXCHANGE_OUTCOME'; END IF;
  SELECT * INTO v_existing_settlement FROM public.exchange_settlements
   WHERE market_id=p_market_id OR idempotency_key=p_idempotency_key;
  IF FOUND THEN
    IF v_existing_settlement.market_id IS DISTINCT FROM p_market_id OR
       v_existing_settlement.outcome IS DISTINCT FROM p_outcome OR
       v_existing_settlement.idempotency_key IS DISTINCT FROM p_idempotency_key THEN
      RAISE EXCEPTION 'EXCHANGE_SETTLEMENT_IDEMPOTENCY_CONFLICT';
    END IF;
    RETURN jsonb_build_object('duplicate',true,'marketId',p_market_id,'outcome',p_outcome);
  END IF;
  SELECT * INTO v_escrow FROM public.wallets WHERE id='wallet-system-escrow' AND wallet_type='ESCROW';
  IF NOT FOUND THEN RAISE EXCEPTION 'EXCHANGE_ESCROW_WALLET_NOT_FOUND'; END IF;

  FOR v_order IN SELECT * FROM public.exchange_orders
    WHERE market_id=p_market_id AND status IN ('OPEN','PARTIAL') AND remaining_reserve>0
    ORDER BY user_id,id FOR UPDATE
  LOOP
    SELECT * INTO v_back_wallet FROM public.wallets WHERE user_id=v_order.user_id AND wallet_type='PLAYER';
    v_transfer:=public.execute_wallet_transfer(
      'exchange-settle-unmatched-'||v_order.id::text,
      'EXCHANGE_SETTLE_UNMATCHED_'||v_order.id::text,
      'BET_ESCROW_REFUND',v_order.remaining_reserve,v_escrow.id,v_back_wallet.id,
      jsonb_build_object('exchange_market_id',p_market_id,'exchange_order_id',v_order.id,'outcome',p_outcome),
      v_now,'led-exchange-unmatched-debit-'||v_order.id::text,
      'Unmatched exchange reserve returned from escrow',
      'led-exchange-unmatched-credit-'||v_order.id::text,
      'Unmatched exchange reserve returned to Main Wallet'
    );
    UPDATE public.exchange_orders SET status='CANCELLED',remaining_stake=0,remaining_reserve=0,updated_at=v_now
     WHERE id=v_order.id;
    v_refunded:=v_refunded+1;
  END LOOP;

  FOR v_match IN SELECT * FROM public.exchange_matches
    WHERE market_id=p_market_id AND status='OPEN' ORDER BY sequence FOR UPDATE
  LOOP
    SELECT * INTO v_back_wallet FROM public.wallets WHERE user_id=v_match.back_user_id AND wallet_type='PLAYER';
    SELECT * INTO v_lay_wallet FROM public.wallets WHERE user_id=v_match.lay_user_id AND wallet_type='PLAYER';
    IF p_outcome='VOID' THEN
      v_amount:=v_match.stake;
      v_transfer:=public.execute_wallet_transfer(
        'exchange-void-back-'||v_match.id::text,'EXCHANGE_VOID_BACK_'||v_match.id::text,
        'BET_ESCROW_REFUND',v_amount,v_escrow.id,v_back_wallet.id,
        jsonb_build_object('exchange_match_id',v_match.id,'outcome','VOID'),
        v_now,'led-exchange-void-back-debit-'||v_match.id::text,'Exchange void Back reserve',
        'led-exchange-void-back-credit-'||v_match.id::text,'Exchange void Back refund');
      IF v_match.lay_liability>0 THEN
        v_transfer:=public.execute_wallet_transfer(
          'exchange-void-lay-'||v_match.id::text,'EXCHANGE_VOID_LAY_'||v_match.id::text,
          'BET_ESCROW_REFUND',v_match.lay_liability,v_escrow.id,v_lay_wallet.id,
          jsonb_build_object('exchange_match_id',v_match.id,'outcome','VOID'),
          v_now,'led-exchange-void-lay-debit-'||v_match.id::text,'Exchange void Lay reserve',
          'led-exchange-void-lay-credit-'||v_match.id::text,'Exchange void Lay refund');
      END IF;
      UPDATE public.exchange_matches SET status='VOID',settled_at=v_now WHERE id=v_match.id;
    ELSE
      v_amount:=v_match.stake+v_match.lay_liability;
      IF v_match.selection=p_outcome THEN
        v_transfer:=public.execute_wallet_transfer(
          'exchange-payout-back-'||v_match.id::text,'EXCHANGE_PAYOUT_BACK_'||v_match.id::text,
          'BET_WIN_PAYOUT',v_amount,v_escrow.id,v_back_wallet.id,
          jsonb_build_object('exchange_match_id',v_match.id,'winner','BACK','outcome',p_outcome),
          v_now,'led-exchange-payout-back-debit-'||v_match.id::text,'Exchange matched payout from escrow',
          'led-exchange-payout-back-credit-'||v_match.id::text,'Exchange matched payout to Back player');
      ELSE
        v_transfer:=public.execute_wallet_transfer(
          'exchange-payout-lay-'||v_match.id::text,'EXCHANGE_PAYOUT_LAY_'||v_match.id::text,
          'BET_WIN_PAYOUT',v_amount,v_escrow.id,v_lay_wallet.id,
          jsonb_build_object('exchange_match_id',v_match.id,'winner','LAY','outcome',p_outcome),
          v_now,'led-exchange-payout-lay-debit-'||v_match.id::text,'Exchange matched payout from escrow',
          'led-exchange-payout-lay-credit-'||v_match.id::text,'Exchange matched payout to Lay player');
      END IF;
      UPDATE public.exchange_matches SET status='SETTLED',settled_at=v_now WHERE id=v_match.id;
    END IF;
    v_matched:=v_matched+1;
  END LOOP;

  INSERT INTO public.exchange_settlements(id,market_id,outcome,idempotency_key,actor_id,matched_count,refunded_orders,created_at)
  VALUES(v_settlement_id,p_market_id,p_outcome,p_idempotency_key,p_actor_id,v_matched,v_refunded,v_now);
  UPDATE public.exchange_markets SET status='SETTLED',sequence=sequence+1,settled_at=v_now,updated_at=v_now
   WHERE id=p_market_id RETURNING * INTO v_market;
  INSERT INTO public.exchange_events(market_id,sequence,event_type,payload,created_at)
  VALUES(p_market_id,v_market.sequence,'MARKET_SETTLED',jsonb_build_object('outcome',p_outcome,'matched',v_matched,'refundedOrders',v_refunded),v_now);
  INSERT INTO public.exchange_audit_logs(market_id,actor_id,action,entity_type,entity_id,details,created_at)
  VALUES(p_market_id,p_actor_id,'MARKET_SETTLED','MARKET',p_market_id,
    jsonb_build_object('outcome',p_outcome,'matched',v_matched,'refundedOrders',v_refunded),v_now);
  RETURN jsonb_build_object('duplicate',false,'marketId',p_market_id,'outcome',p_outcome,
    'matched',v_matched,'refundedOrders',v_refunded,'settlementId',v_settlement_id);
END $$;

REVOKE ALL ON FUNCTION public.exchange_place_order(text,text,text,text,numeric,numeric,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.exchange_cancel_order(uuid,text,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.exchange_set_market_status(text,text,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.exchange_configure_market(text,boolean,text,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.exchange_update_fair_odds(text,numeric,numeric,numeric,jsonb,timestamptz) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.exchange_settle_market(text,text,text,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.exchange_upsert_provider(text,text,text,numeric,numeric,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.exchange_upsert_provider_limit(text,text,boolean,numeric,numeric,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.exchange_place_order(text,text,text,text,numeric,numeric,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.exchange_cancel_order(uuid,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.exchange_set_market_status(text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.exchange_configure_market(text,boolean,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.exchange_update_fair_odds(text,numeric,numeric,numeric,jsonb,timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.exchange_settle_market(text,text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.exchange_upsert_provider(text,text,text,numeric,numeric,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.exchange_upsert_provider_limit(text,text,boolean,numeric,numeric,text) TO service_role;
NOTIFY pgrst,'reload schema';
