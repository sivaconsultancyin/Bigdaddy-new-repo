-- Owner-selectable Andar Bahar fair shuffle engines.
CREATE TABLE IF NOT EXISTS public.andar_bahar_engine_config (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  active_engine TEXT NOT NULL DEFAULT 'ENGINE_1'
    CHECK (active_engine IN ('ENGINE_1', 'ENGINE_2')),
  updated_by TEXT,
  updated_by_username TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.andar_bahar_engine_config (id, active_engine)
VALUES (1, 'ENGINE_1')
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.andar_bahar_engine_audit (
  id TEXT PRIMARY KEY,
  previous_engine TEXT NOT NULL,
  active_engine TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_username TEXT NOT NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.andar_bahar_engine_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.andar_bahar_engine_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON public.andar_bahar_engine_config, public.andar_bahar_engine_audit FROM anon, authenticated;
GRANT ALL PRIVILEGES ON public.andar_bahar_engine_config, public.andar_bahar_engine_audit TO service_role;

CREATE OR REPLACE FUNCTION public.set_andar_bahar_engine_config(
  p_active_engine TEXT,
  p_actor_id TEXT,
  p_actor_username TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_previous TEXT;
  v_config public.andar_bahar_engine_config%ROWTYPE;
BEGIN
  IF p_active_engine NOT IN ('ENGINE_1', 'ENGINE_2')
     OR p_actor_id IS NULL OR length(btrim(p_actor_id)) = 0
     OR p_actor_username IS NULL OR length(btrim(p_actor_username)) = 0 THEN
    RAISE EXCEPTION 'INVALID_ANDAR_BAHAR_ENGINE_CONFIG' USING ERRCODE = 'P0001';
  END IF;

  SELECT active_engine INTO v_previous
  FROM public.andar_bahar_engine_config
  WHERE id = 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ANDAR_BAHAR_ENGINE_CONFIG_MISSING' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.andar_bahar_engine_config
  SET active_engine = p_active_engine,
      updated_by = p_actor_id,
      updated_by_username = p_actor_username,
      updated_at = NOW()
  WHERE id = 1
  RETURNING * INTO v_config;

  IF v_previous IS DISTINCT FROM p_active_engine THEN
    INSERT INTO public.andar_bahar_engine_audit (
      id, previous_engine, active_engine, actor_id, actor_username, changed_at
    ) VALUES (
      pg_catalog.gen_random_uuid()::text, v_previous, p_active_engine,
      p_actor_id, p_actor_username, NOW()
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

REVOKE ALL ON FUNCTION public.set_andar_bahar_engine_config(TEXT,TEXT,TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_andar_bahar_engine_config(TEXT,TEXT,TEXT) TO service_role;
