-- Durable idempotency for push-only Cricket API events.
-- Score payloads and scorecards are deliberately NOT stored here.
CREATE TABLE IF NOT EXISTS public.cricket_provider_webhook_events (
  event_id UUID PRIMARY KEY,
  match_id TEXT NOT NULL,
  sequence BIGINT NOT NULL CHECK (sequence > 0),
  event_type TEXT NOT NULL CHECK (event_type IN ('fixture','live_score','scorecard')),
  payload_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'RECEIVED'
    CHECK (status IN ('RECEIVED','PROCESSING','PROCESSED','FAILED')),
  attempts INTEGER NOT NULL DEFAULT 0,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ,
  last_error TEXT
);

CREATE TABLE IF NOT EXISTS public.cricket_provider_webhook_cursors (
  match_id TEXT PRIMARY KEY,
  last_sequence BIGINT NOT NULL DEFAULT 0,
  in_flight_event_id UUID,
  lease_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.cricket_provider_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cricket_provider_webhook_cursors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cricket_provider_webhook_events FROM anon, authenticated;
REVOKE ALL ON public.cricket_provider_webhook_cursors FROM anon, authenticated;
GRANT ALL ON public.cricket_provider_webhook_events TO service_role;
GRANT ALL ON public.cricket_provider_webhook_cursors TO service_role;

CREATE OR REPLACE FUNCTION public.claim_cricket_provider_webhook_event(
  p_event_id UUID,
  p_match_id TEXT,
  p_sequence BIGINT,
  p_event_type TEXT,
  p_payload_hash TEXT
) RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_event public.cricket_provider_webhook_events%ROWTYPE;
  v_cursor public.cricket_provider_webhook_cursors%ROWTYPE;
BEGIN
  IF p_match_id IS NULL OR length(trim(p_match_id)) = 0 OR p_sequence <= 0
     OR p_event_type NOT IN ('fixture','live_score','scorecard') THEN
    RAISE EXCEPTION 'INVALID_CRICKET_WEBHOOK_EVENT';
  END IF;

  INSERT INTO public.cricket_provider_webhook_events(
    event_id,match_id,sequence,event_type,payload_hash
  ) VALUES (p_event_id,p_match_id,p_sequence,p_event_type,p_payload_hash)
  ON CONFLICT(event_id) DO NOTHING;

  SELECT * INTO v_event
  FROM public.cricket_provider_webhook_events
  WHERE event_id=p_event_id
  FOR UPDATE;

  IF v_event.match_id <> p_match_id OR v_event.sequence <> p_sequence
     OR v_event.event_type <> p_event_type OR v_event.payload_hash <> p_payload_hash THEN
    RAISE EXCEPTION 'CRICKET_WEBHOOK_EVENT_ID_COLLISION';
  END IF;
  IF v_event.status='PROCESSED' THEN
    RETURN 'DUPLICATE';
  END IF;

  INSERT INTO public.cricket_provider_webhook_cursors(match_id)
  VALUES(p_match_id) ON CONFLICT(match_id) DO NOTHING;
  SELECT * INTO v_cursor
  FROM public.cricket_provider_webhook_cursors
  WHERE match_id=p_match_id
  FOR UPDATE;

  IF p_sequence <= v_cursor.last_sequence THEN
    UPDATE public.cricket_provider_webhook_events
      SET status='PROCESSED',processed_at=COALESCE(processed_at,NOW())
      WHERE event_id=p_event_id;
    RETURN 'STALE';
  END IF;

  IF v_cursor.in_flight_event_id = p_event_id
     AND v_cursor.lease_until > NOW() THEN
    RETURN 'IN_PROGRESS';
  END IF;

  IF v_cursor.in_flight_event_id IS NOT NULL
     AND v_cursor.in_flight_event_id <> p_event_id
     AND v_cursor.lease_until > NOW() THEN
    RETURN 'IN_PROGRESS';
  END IF;

  UPDATE public.cricket_provider_webhook_cursors
    SET in_flight_event_id=p_event_id,lease_until=NOW()+INTERVAL '60 seconds',updated_at=NOW()
    WHERE match_id=p_match_id;
  UPDATE public.cricket_provider_webhook_events
    SET status='PROCESSING',attempts=attempts+1,received_at=NOW(),last_error=NULL
    WHERE event_id=p_event_id;
  RETURN 'CLAIMED';
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_cricket_provider_webhook_event(
  p_event_id UUID,p_match_id TEXT,p_sequence BIGINT
) RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.cricket_provider_webhook_events
    SET status='PROCESSED',processed_at=NOW(),last_error=NULL
    WHERE event_id=p_event_id AND match_id=p_match_id AND sequence=p_sequence;
  IF NOT FOUND THEN RETURN FALSE; END IF;
  UPDATE public.cricket_provider_webhook_cursors
    SET last_sequence=GREATEST(last_sequence,p_sequence),
        in_flight_event_id=NULL,lease_until=NULL,updated_at=NOW()
    WHERE match_id=p_match_id AND in_flight_event_id=p_event_id;
  RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.fail_cricket_provider_webhook_event(
  p_event_id UUID,p_match_id TEXT,p_error TEXT
) RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.cricket_provider_webhook_events
    SET status='FAILED',last_error=left(COALESCE(p_error,''),1000)
    WHERE event_id=p_event_id AND match_id=p_match_id AND status<>'PROCESSED';
  UPDATE public.cricket_provider_webhook_cursors
    SET in_flight_event_id=NULL,lease_until=NULL,updated_at=NOW()
    WHERE match_id=p_match_id AND in_flight_event_id=p_event_id;
  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_cricket_provider_webhook_event(UUID,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_cricket_provider_webhook_event(UUID,TEXT,BIGINT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fail_cricket_provider_webhook_event(UUID,TEXT,TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_cricket_provider_webhook_event(UUID,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_cricket_provider_webhook_event(UUID,TEXT,BIGINT) TO service_role;
GRANT EXECUTE ON FUNCTION public.fail_cricket_provider_webhook_event(UUID,TEXT,TEXT) TO service_role;
