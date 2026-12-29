-- Allow a 7-minute durable worker lease with a 5-minute heartbeat.
-- The extra two-minute margin tolerates scheduling/network jitter without
-- allowing two instances to hold the same worker lease concurrently.
CREATE OR REPLACE FUNCTION public.acquire_game_worker_lease(
  p_lease_key TEXT,
  p_worker_id TEXT,
  p_lease_seconds INTEGER DEFAULT 15
) RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_token BIGINT;
BEGIN
  IF p_lease_key IS NULL OR p_lease_key = ''
     OR p_worker_id IS NULL OR p_worker_id = ''
     OR p_lease_seconds < 3 OR p_lease_seconds > 600 THEN
    RAISE EXCEPTION 'INVALID_GAME_WORKER_LEASE' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.game_worker_leases(
    lease_key, worker_id, lease_until, heartbeat_at, updated_at, fencing_token
  )
  VALUES (
    p_lease_key, p_worker_id,
    NOW() + make_interval(secs => p_lease_seconds),
    NOW(), NOW(), 1
  )
  ON CONFLICT (lease_key) DO UPDATE SET
    worker_id = EXCLUDED.worker_id,
    lease_until = EXCLUDED.lease_until,
    heartbeat_at = NOW(),
    updated_at = NOW(),
    fencing_token = CASE
      WHEN public.game_worker_leases.lease_until <= NOW()
        THEN public.game_worker_leases.fencing_token + 1
      ELSE public.game_worker_leases.fencing_token
    END
  WHERE public.game_worker_leases.lease_until <= NOW()
     OR public.game_worker_leases.worker_id = EXCLUDED.worker_id
  RETURNING fencing_token INTO v_token;

  RETURN v_token;
END;
$function$;

REVOKE ALL ON FUNCTION public.acquire_game_worker_lease(TEXT, TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.acquire_game_worker_lease(TEXT, TEXT, INTEGER)
  TO service_role;

NOTIFY pgrst, 'reload schema';
