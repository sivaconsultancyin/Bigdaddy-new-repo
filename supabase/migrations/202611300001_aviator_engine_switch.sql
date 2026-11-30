-- Aviator engine selection is a single persisted enum, so two algorithms can never be active at once.
ALTER TABLE public.aviator_rounds
  ADD COLUMN IF NOT EXISTS algorithm_version TEXT NOT NULL DEFAULT 'HMAC_V1';

ALTER TABLE public.aviator_rounds
  DROP CONSTRAINT IF EXISTS aviator_rounds_algorithm_version_check;
ALTER TABLE public.aviator_rounds
  ADD CONSTRAINT aviator_rounds_algorithm_version_check
  CHECK (algorithm_version IN ('HMAC_V1', 'RANGE_70_20_10_V1'));

CREATE TABLE IF NOT EXISTS public.aviator_engine_config (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  active_engine TEXT NOT NULL DEFAULT 'HMAC_V1'
    CHECK (active_engine IN ('HMAC_V1', 'RANGE_70_20_10_V1', 'NONE')),
  updated_by TEXT,
  updated_by_username TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.aviator_engine_config (id, active_engine)
VALUES (1, 'HMAC_V1')
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.aviator_engine_audit (
  id TEXT PRIMARY KEY,
  previous_engine TEXT NOT NULL,
  active_engine TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_username TEXT NOT NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.aviator_engine_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.aviator_engine_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON public.aviator_engine_config, public.aviator_engine_audit FROM anon, authenticated;
GRANT ALL PRIVILEGES ON public.aviator_engine_config, public.aviator_engine_audit TO service_role;

CREATE OR REPLACE FUNCTION public.set_aviator_engine_config(
  p_active_engine TEXT,
  p_actor_id TEXT,
  p_actor_username TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_previous TEXT;
  v_config public.aviator_engine_config%ROWTYPE;
BEGIN
  IF p_active_engine NOT IN ('HMAC_V1', 'RANGE_70_20_10_V1', 'NONE')
     OR p_actor_id IS NULL OR length(btrim(p_actor_id)) = 0
     OR p_actor_username IS NULL OR length(btrim(p_actor_username)) = 0 THEN
    RAISE EXCEPTION 'INVALID_AVIATOR_ENGINE_CONFIG' USING ERRCODE = 'P0001';
  END IF;

  SELECT active_engine INTO v_previous
  FROM public.aviator_engine_config
  WHERE id = 1
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.aviator_engine_config (id, active_engine)
    VALUES (1, 'HMAC_V1')
    ON CONFLICT (id) DO NOTHING;
    SELECT active_engine INTO v_previous
    FROM public.aviator_engine_config WHERE id = 1 FOR UPDATE;
  END IF;

  UPDATE public.aviator_engine_config
  SET active_engine = p_active_engine,
      updated_by = p_actor_id,
      updated_by_username = p_actor_username,
      updated_at = NOW()
  WHERE id = 1
  RETURNING * INTO v_config;

  IF v_previous IS DISTINCT FROM p_active_engine THEN
    INSERT INTO public.aviator_engine_audit (
      id, previous_engine, active_engine, actor_id, actor_username, changed_at
    ) VALUES (
      gen_random_uuid()::text, v_previous, p_active_engine, p_actor_id, p_actor_username, NOW()
    );
  END IF;

  RETURN jsonb_build_object(
    'activeEngine', v_config.active_engine,
    'updatedBy', v_config.updated_by,
    'updatedByUsername', v_config.updated_by_username,
    'updatedAt', v_config.updated_at
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.set_aviator_engine_config(TEXT,TEXT,TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_aviator_engine_config(TEXT,TEXT,TEXT) TO service_role;

-- Preserve the existing worker lease fencing while persisting the algorithm per round.
CREATE OR REPLACE FUNCTION public.persist_aviator_round_fenced(
  p_round JSONB, p_worker_id TEXT, p_fencing_token BIGINT
) RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_active_engine TEXT;
BEGIN
  IF p_round IS NULL OR p_round->>'id' IS NULL OR p_worker_id IS NULL OR p_fencing_token IS NULL
     OR COALESCE(p_round->>'algorithmVersion', 'HMAC_V1') NOT IN ('HMAC_V1', 'RANGE_70_20_10_V1') THEN
    RAISE EXCEPTION 'GAME_WORKER_FENCE_REJECTED' USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1 FROM public.game_worker_leases
    WHERE lease_key = 'game-aviator' AND worker_id = p_worker_id
      AND fencing_token = p_fencing_token AND lease_until > clock_timestamp()
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GAME_WORKER_FENCE_REJECTED' USING ERRCODE = 'P0001';
  END IF;

  -- A new round must match the currently selected engine. FOR SHARE makes
  -- the config read linearizable with OWNER switches; existing rounds retain
  -- their stored algorithm even after the global selection changes.
  IF NOT EXISTS (SELECT 1 FROM public.aviator_rounds WHERE id = p_round->>'id') THEN
    SELECT active_engine INTO v_active_engine
    FROM public.aviator_engine_config
    WHERE id = 1
    FOR SHARE;
    IF v_active_engine IS DISTINCT FROM p_round->>'algorithmVersion' THEN
      RAISE EXCEPTION 'AVIATOR_ENGINE_CONFIG_CHANGED_RETRY' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  INSERT INTO public.aviator_rounds(
    id, round_number, status, multiplier, crash_multiplier, algorithm_version,
    waiting_ends_at_ms, started_at_ms, crashed_at_ms, total_bets_count,
    total_bet_amount, tick_sequence, server_seed, server_seed_hash, created_at, updated_at
  ) VALUES (
    p_round->>'id', (p_round->>'roundNumber')::BIGINT, p_round->>'status',
    (p_round->>'multiplier')::NUMERIC, (p_round->>'crashMultiplier')::NUMERIC,
    COALESCE(p_round->>'algorithmVersion', 'HMAC_V1'),
    NULLIF(p_round->>'waitingEndsAtMs','')::BIGINT,
    NULLIF(p_round->>'startedAtMs','')::BIGINT,
    NULLIF(p_round->>'crashedAtMs','')::BIGINT,
    (p_round->>'totalBetsCount')::INTEGER,
    COALESCE(p_round->>'totalBetAmount','0')::NUMERIC,
    (p_round->>'tickSequence')::BIGINT, p_round->>'serverSeed', p_round->>'serverSeedHash',
    COALESCE(NULLIF(p_round->>'createdAt','')::timestamptz, NOW()),
    COALESCE(NULLIF(p_round->>'updatedAt','')::timestamptz, NOW())
  )
  ON CONFLICT(id) DO UPDATE SET
    status = EXCLUDED.status,
    multiplier = EXCLUDED.multiplier,
    waiting_ends_at_ms = EXCLUDED.waiting_ends_at_ms,
    started_at_ms = EXCLUDED.started_at_ms,
    crashed_at_ms = EXCLUDED.crashed_at_ms,
    total_bets_count = EXCLUDED.total_bets_count,
    total_bet_amount = EXCLUDED.total_bet_amount,
    tick_sequence = EXCLUDED.tick_sequence,
    updated_at = EXCLUDED.updated_at
  WHERE public.aviator_rounds.algorithm_version = EXCLUDED.algorithm_version
    AND CASE public.aviator_rounds.status
      WHEN 'WAITING' THEN 0 WHEN 'RUNNING' THEN 1 WHEN 'CRASHED' THEN 2
      WHEN 'SETTLED' THEN 3 ELSE -1 END
    <= CASE EXCLUDED.status
      WHEN 'WAITING' THEN 0 WHEN 'RUNNING' THEN 1 WHEN 'CRASHED' THEN 2
      WHEN 'SETTLED' THEN 3 ELSE -1 END;

  RETURN TRUE;
END;
$function$;

REVOKE ALL ON FUNCTION public.persist_aviator_round_fenced(JSONB,TEXT,BIGINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.persist_aviator_round_fenced(JSONB,TEXT,BIGINT) TO service_role;

INSERT INTO public.aviator_schema_version (component, version)
VALUES ('engine_switch', 1)
ON CONFLICT (component) DO UPDATE
SET version = GREATEST(public.aviator_schema_version.version, EXCLUDED.version),
    applied_at = NOW();
