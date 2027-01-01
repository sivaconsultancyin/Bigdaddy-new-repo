-- Player collateral is custodied by BigDaddy; Cricket API receives only opaque reservation IDs.
CREATE TABLE IF NOT EXISTS public.cricket_exchange_player_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_user_id text NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  market_id text NOT NULL REFERENCES public.exchange_markets(id) ON DELETE RESTRICT,
  reservation_key text NOT NULL UNIQUE,
  order_stake_paise numeric(30,0) NOT NULL CHECK (order_stake_paise > 0 AND order_stake_paise=trunc(order_stake_paise)),
  reserved_paise numeric(30,0) NOT NULL CHECK (reserved_paise > 0 AND reserved_paise=trunc(reserved_paise)),
  released_paise numeric(30,0) NOT NULL DEFAULT 0 CHECK (released_paise>=0 AND released_paise<=reserved_paise),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','RELEASED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cricket_exchange_player_reservations_market_idx
  ON public.cricket_exchange_player_reservations(player_user_id,market_id,status);

CREATE TABLE IF NOT EXISTS public.cricket_exchange_player_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id uuid NOT NULL REFERENCES public.cricket_exchange_player_reservations(id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL UNIQUE,
  amount_paise numeric(30,0) NOT NULL CHECK (amount_paise>0 AND amount_paise=trunc(amount_paise)),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.cricket_exchange_player_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cricket_exchange_player_movements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cricket_exchange_player_reservations,public.cricket_exchange_player_movements
  FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.cricket_exchange_player_reservations,
  public.cricket_exchange_player_movements TO service_role;

CREATE OR REPLACE FUNCTION public.cricket_exchange_reserve_player_order(
  p_player_user_id text,p_market_id text,p_order_stake_paise numeric,
  p_amount_paise numeric,p_reservation_key text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  v_existing public.cricket_exchange_player_reservations%ROWTYPE;
  v_player public.wallets%ROWTYPE;
  v_escrow public.wallets%ROWTYPE;
  v_market public.exchange_markets%ROWTYPE;
  v_id uuid:=gen_random_uuid();
  v_transfer jsonb;
BEGIN
  IF COALESCE(btrim(p_player_user_id),'')='' OR COALESCE(btrim(p_market_id),'')='' OR
     COALESCE(btrim(p_reservation_key),'')='' OR length(p_reservation_key)>180 OR
     p_order_stake_paise IS NULL OR p_order_stake_paise<=0 OR p_order_stake_paise<>trunc(p_order_stake_paise) OR p_order_stake_paise>=1e30 OR
     p_amount_paise IS NULL OR p_amount_paise<=0 OR p_amount_paise<>trunc(p_amount_paise) OR p_amount_paise>=1e30 THEN
    RAISE EXCEPTION 'INVALID_CRICKET_PLAYER_RESERVATION';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('CRICKET_PLAYER_RESERVE:'||p_reservation_key,0));
  SELECT * INTO v_existing FROM public.cricket_exchange_player_reservations
    WHERE reservation_key=p_reservation_key FOR UPDATE;
  IF FOUND THEN
    IF v_existing.player_user_id IS DISTINCT FROM p_player_user_id OR
       v_existing.market_id IS DISTINCT FROM p_market_id OR
       v_existing.order_stake_paise IS DISTINCT FROM p_order_stake_paise OR
       v_existing.reserved_paise IS DISTINCT FROM p_amount_paise THEN
      RAISE EXCEPTION 'CRICKET_PLAYER_RESERVATION_IDEMPOTENCY_CONFLICT';
    END IF;
    RETURN jsonb_build_object('reservationId',v_existing.id,'reservedPaise',v_existing.reserved_paise,
      'releasedPaise',v_existing.released_paise,'status',v_existing.status,'duplicate',true);
  END IF;
  SELECT * INTO v_market FROM public.exchange_markets WHERE id=p_market_id FOR UPDATE;
  IF NOT FOUND OR v_market.sport<>'CRICKET' OR NOT v_market.enabled OR v_market.status NOT IN ('OPEN','IN_PLAY') THEN
    RAISE EXCEPTION 'CRICKET_LIQUIDITY_MARKET_NOT_OPEN';
  END IF;
  IF p_order_stake_paise>v_market.max_order_stake OR p_amount_paise>v_market.max_market_liability THEN
    RAISE EXCEPTION 'CRICKET_PLAYER_EXCHANGE_LIMIT_EXCEEDED';
  END IF;
  SELECT * INTO v_player FROM public.wallets WHERE user_id=p_player_user_id AND wallet_type='PLAYER' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MAIN_WALLET_NOT_FOUND'; END IF;
  SELECT * INTO v_escrow FROM public.wallets WHERE id='wallet-system-escrow' AND wallet_type='ESCROW' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'BET_ESCROW_WALLET_NOT_FOUND'; END IF;
  IF v_player.balance<p_amount_paise THEN RAISE EXCEPTION 'INSUFFICIENT_MAIN_WALLET_BALANCE'; END IF;

  v_transfer:=public.execute_wallet_transfer(
    'cricket-player-reserve-'||v_id::text,'CRICKET_PLAYER_RESERVE_'||v_id::text,
    'BET_ESCROW_LOCK',p_amount_paise,v_player.id,v_escrow.id,
    jsonb_build_object('cricket_exchange_player_reservation',true,'reservation_id',v_id,
      'player_user_id',p_player_user_id,'market_id',p_market_id),
    now(),'cricket-player-reserve-debit-'||v_id::text,'Cricket exchange player stake from Main Wallet',
    'cricket-player-reserve-credit-'||v_id::text,'Cricket exchange player stake to shared escrow'
  );
  INSERT INTO public.cricket_exchange_player_reservations(
    id,player_user_id,market_id,reservation_key,order_stake_paise,reserved_paise,status
  ) VALUES(v_id,p_player_user_id,p_market_id,p_reservation_key,p_order_stake_paise,p_amount_paise,'ACTIVE');
  RETURN jsonb_build_object('reservationId',v_id,'reservedPaise',p_amount_paise,
    'releasedPaise',0,'status','ACTIVE','duplicate',false);
END;
$$;

CREATE OR REPLACE FUNCTION public.cricket_exchange_release_player_order(
  p_reservation_id uuid,p_amount_paise numeric,p_idempotency_key text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  v_reservation public.cricket_exchange_player_reservations%ROWTYPE;
  v_movement public.cricket_exchange_player_movements%ROWTYPE;
  v_player public.wallets%ROWTYPE;
  v_escrow public.wallets%ROWTYPE;
  v_transfer jsonb;
BEGIN
  IF p_reservation_id IS NULL OR COALESCE(btrim(p_idempotency_key),'')='' OR
     length(p_idempotency_key)>180 OR p_amount_paise IS NULL OR
     p_amount_paise<=0 OR p_amount_paise<>trunc(p_amount_paise) OR p_amount_paise>=1e30 THEN
    RAISE EXCEPTION 'INVALID_CRICKET_PLAYER_RELEASE';
  END IF;
  SELECT * INTO v_reservation FROM public.cricket_exchange_player_reservations
    WHERE id=p_reservation_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRICKET_PLAYER_RESERVATION_NOT_FOUND'; END IF;
  SELECT * INTO v_movement FROM public.cricket_exchange_player_movements
    WHERE idempotency_key=p_idempotency_key;
  IF FOUND THEN
    IF v_movement.reservation_id IS DISTINCT FROM p_reservation_id OR
       v_movement.amount_paise IS DISTINCT FROM p_amount_paise THEN
      RAISE EXCEPTION 'CRICKET_PLAYER_RELEASE_IDEMPOTENCY_CONFLICT';
    END IF;
    RETURN jsonb_build_object('reservationId',p_reservation_id,'releasedPaise',v_reservation.released_paise,
      'remainingPaise',v_reservation.reserved_paise-v_reservation.released_paise,
      'status',v_reservation.status,'duplicate',true);
  END IF;
  IF v_reservation.status<>'ACTIVE' OR
     v_reservation.released_paise+p_amount_paise>v_reservation.reserved_paise THEN
    RAISE EXCEPTION 'CRICKET_PLAYER_RELEASE_EXCEEDS_RESERVE';
  END IF;
  SELECT * INTO v_player FROM public.wallets WHERE user_id=v_reservation.player_user_id AND wallet_type='PLAYER' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MAIN_WALLET_NOT_FOUND'; END IF;
  SELECT * INTO v_escrow FROM public.wallets WHERE id='wallet-system-escrow' AND wallet_type='ESCROW' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'BET_ESCROW_WALLET_NOT_FOUND'; END IF;
  v_transfer:=public.execute_wallet_transfer(
    'cricket-player-release-'||md5(p_idempotency_key),
    p_idempotency_key,'BET_ESCROW_REFUND',p_amount_paise,v_escrow.id,v_player.id,
    jsonb_build_object('cricket_exchange_player_release',true,'reservation_id',p_reservation_id,
      'player_user_id',v_reservation.player_user_id,'market_id',v_reservation.market_id),
    now(),'cricket-player-release-debit-'||md5(p_idempotency_key),
    'Release unmatched cricket exchange player reserve from escrow',
    'cricket-player-release-credit-'||md5(p_idempotency_key),
    'Return unmatched cricket exchange player reserve to Main Wallet'
  );
  INSERT INTO public.cricket_exchange_player_movements(reservation_id,idempotency_key,amount_paise)
    VALUES(p_reservation_id,p_idempotency_key,p_amount_paise);
  UPDATE public.cricket_exchange_player_reservations
    SET released_paise=released_paise+p_amount_paise,
        status=CASE WHEN released_paise+p_amount_paise=reserved_paise THEN 'RELEASED' ELSE 'ACTIVE' END,
        updated_at=now()
    WHERE id=p_reservation_id RETURNING * INTO v_reservation;
  RETURN jsonb_build_object('reservationId',v_reservation.id,'releasedPaise',v_reservation.released_paise,
    'remainingPaise',v_reservation.reserved_paise-v_reservation.released_paise,
    'status',v_reservation.status,'duplicate',false);
END;
$$;

REVOKE ALL ON FUNCTION public.cricket_exchange_reserve_player_order(text,text,numeric,numeric,text)
  FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.cricket_exchange_release_player_order(uuid,numeric,text)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_exchange_reserve_player_order(text,text,numeric,numeric,text)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.cricket_exchange_release_player_order(uuid,numeric,text)
  TO service_role;
NOTIFY pgrst,'reload schema';
