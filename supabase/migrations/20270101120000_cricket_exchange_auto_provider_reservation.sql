-- Select and reserve from an eligible approved provider in one database transaction.
-- Provider identity and wallet balances remain inside BigDaddy.
CREATE OR REPLACE FUNCTION public.cricket_exchange_reserve_any_provider_liquidity(
  p_market_id text,
  p_order_stake_paise numeric,
  p_amount_paise numeric,
  p_reservation_key text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  v_candidate record;
  v_result jsonb;
  v_existing_provider text;
  v_last_error text := 'CRICKET_LIQUIDITY_NO_ELIGIBLE_PROVIDER';
BEGIN
  IF COALESCE(btrim(p_market_id),'')='' OR COALESCE(btrim(p_reservation_key),'')='' OR
     length(p_reservation_key)>180 OR p_order_stake_paise IS NULL OR
     p_order_stake_paise<=0 OR p_order_stake_paise<>trunc(p_order_stake_paise) OR
     p_order_stake_paise>=1e30 OR p_amount_paise IS NULL OR p_amount_paise<=0 OR
     p_amount_paise<>trunc(p_amount_paise) OR p_amount_paise>=1e30 THEN
    RAISE EXCEPTION 'INVALID_CRICKET_LIQUIDITY_RESERVATION';
  END IF;

  -- Serialize the reservation key globally so concurrent retries cannot select different providers.
  PERFORM pg_advisory_xact_lock(hashtextextended('CRICKET_LIQUIDITY_RESERVATION_KEY:'||p_reservation_key,0));

  -- Resolve retries before filtering on remaining capacity; an already-held
  -- reservation must replay successfully even when it consumed the provider limit.
  SELECT provider_user_id INTO v_existing_provider
  FROM public.cricket_exchange_liquidity_reservations
  WHERE reservation_key=p_reservation_key;
  IF FOUND THEN
    v_result:=public.cricket_exchange_reserve_provider_liquidity(
      v_existing_provider,p_market_id,p_order_stake_paise,p_amount_paise,p_reservation_key
    );
    RETURN v_result || jsonb_build_object('providerUserId',v_existing_provider);
  END IF;

  FOR v_candidate IN
    SELECT p.user_id
    FROM public.exchange_liquidity_providers p
    JOIN public.exchange_provider_limits l
      ON l.provider_user_id=p.user_id AND l.market_id=p_market_id AND l.enabled=true
    JOIN public.wallets w
      ON w.user_id=p.user_id AND w.wallet_type='PLAYER'
    WHERE p.status='APPROVED'
      AND p_order_stake_paise<=LEAST(p.max_order_stake,l.max_order_stake)
      AND p_amount_paise<=LEAST(p.max_market_liability,l.max_market_liability)
      AND w.balance>=p_amount_paise
      AND (
        SELECT COALESCE(SUM(r.reserved_paise-r.released_paise),0)
        FROM public.cricket_exchange_liquidity_reservations r
        WHERE r.provider_user_id=p.user_id AND r.market_id=p_market_id AND r.status='ACTIVE'
      ) + p_amount_paise <= LEAST(p.max_market_liability,l.max_market_liability)
    ORDER BY p.user_id
  LOOP
    BEGIN
      v_result:=public.cricket_exchange_reserve_provider_liquidity(
        v_candidate.user_id,p_market_id,p_order_stake_paise,p_amount_paise,p_reservation_key
      );
      RETURN v_result || jsonb_build_object('providerUserId',v_candidate.user_id);
    EXCEPTION WHEN OTHERS THEN
      v_last_error:=SQLERRM;
      CONTINUE;
    END;
  END LOOP;

  RAISE EXCEPTION '%',v_last_error;
END;
$$;

REVOKE ALL ON FUNCTION public.cricket_exchange_reserve_any_provider_liquidity(text,numeric,numeric,text)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_exchange_reserve_any_provider_liquidity(text,numeric,numeric,text)
  TO service_role;
