-- Keep the immutable Andar Bahar deal queue from the initial WAITING snapshot.
-- Later checkpoints may omit it; merge their state so recovery still has the queue.
CREATE OR REPLACE FUNCTION public.persist_game_round_fenced(
  p_round JSONB,p_worker_id TEXT,p_fencing_token BIGINT
) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_game_id TEXT;
BEGIN
  v_game_id := p_round->>'gameId';
  IF p_round IS NULL OR v_game_id IS NULL OR p_round->>'id' IS NULL
     OR p_worker_id IS NULL OR p_fencing_token IS NULL THEN
    RAISE EXCEPTION 'GAME_WORKER_FENCE_REJECTED' USING ERRCODE = 'P0001';
  END IF;
  PERFORM 1 FROM public.game_worker_leases
    WHERE lease_key=v_game_id AND worker_id=p_worker_id
      AND fencing_token=p_fencing_token AND lease_until>clock_timestamp()
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GAME_WORKER_FENCE_REJECTED' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.game_rounds
    (id,game_id,engine_key,round_number,status,state,starts_at,betting_closes_at,ends_at,updated_at)
  VALUES (
    p_round->>'id',v_game_id,p_round->>'engineKey',(p_round->>'roundNumber')::BIGINT,
    p_round->>'status',COALESCE(p_round->'state','{}'::jsonb),
    NULLIF(p_round->>'startsAt','')::timestamptz,
    NULLIF(p_round->>'bettingClosesAt','')::timestamptz,
    NULLIF(p_round->>'endsAt','')::timestamptz,
    COALESCE(NULLIF(p_round->>'updatedAt','')::timestamptz,NOW())
  )
  ON CONFLICT (id) DO UPDATE SET
    status=EXCLUDED.status,
    state=CASE
      WHEN EXCLUDED.engine_key='ANDAR_BAHAR'
        THEN public.game_rounds.state || EXCLUDED.state
      ELSE EXCLUDED.state
    END,
    starts_at=EXCLUDED.starts_at,
    betting_closes_at=EXCLUDED.betting_closes_at,
    ends_at=EXCLUDED.ends_at,
    updated_at=GREATEST(public.game_rounds.updated_at,EXCLUDED.updated_at)
  WHERE CASE public.game_rounds.status
      WHEN 'WAITING' THEN 0 WHEN 'RUNNING' THEN 1 WHEN 'SETTLING' THEN 2
      WHEN 'SETTLED' THEN 3 WHEN 'CANCELLED' THEN 4 ELSE -1 END
    <= CASE EXCLUDED.status
      WHEN 'WAITING' THEN 0 WHEN 'RUNNING' THEN 1 WHEN 'SETTLING' THEN 2
      WHEN 'SETTLED' THEN 3 WHEN 'CANCELLED' THEN 4 ELSE -1 END;
  RETURN TRUE;
END;
$function$;
