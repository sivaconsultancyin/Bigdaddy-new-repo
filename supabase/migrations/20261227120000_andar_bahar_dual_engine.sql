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
