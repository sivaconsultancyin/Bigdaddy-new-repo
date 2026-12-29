-- Permanently remove Football as a product feature and clean its operational data.
-- Outstanding Football stakes are void-refunded first. Wallet transactions, ledger entries,
-- and audit history are intentionally retained.

BEGIN;

DO $football_bets$
DECLARE
  v_match record;
BEGIN
  -- Never drop Football bet rows while any OPEN stake cannot be refunded.
  IF to_regclass('public.football_bets') IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.football_bets WHERE status = 'OPEN')
     AND to_regprocedure('public.football_settle_bets(uuid,text,uuid)') IS NULL THEN
    RAISE EXCEPTION 'FOOTBALL_CLEANUP_CANNOT_REFUND_OPEN_BETS: settlement function is missing';
  END IF;

  IF to_regclass('public.football_matches') IS NOT NULL
     AND to_regclass('public.football_bets') IS NOT NULL
     AND to_regprocedure('public.football_settle_bets(uuid,text,uuid)') IS NOT NULL THEN
    FOR v_match IN EXECUTE
      'SELECT DISTINCT match_id AS id FROM public.football_bets WHERE status = ''OPEN'' ORDER BY match_id'
    LOOP
      PERFORM public.football_settle_bets(v_match.id, 'VOID', NULL);
    END LOOP;
  END IF;
END;
$football_bets$;

DO $football_exchange$
DECLARE
  v_market record;
  v_actor_id text;
BEGIN
  IF to_regclass('public.exchange_markets') IS NOT NULL THEN
    SELECT id INTO v_actor_id FROM public.users
     WHERE role = 'OWNER' ORDER BY created_at, id LIMIT 1;

    FOR v_market IN
      SELECT id FROM public.exchange_markets WHERE sport = 'FOOTBALL' ORDER BY id
    LOOP
      IF NOT EXISTS (SELECT 1 FROM public.exchange_settlements WHERE market_id = v_market.id) THEN
        IF v_actor_id IS NULL THEN
          RAISE EXCEPTION 'FOOTBALL_CLEANUP_REQUIRES_OWNER_AUDIT_ACTOR';
        END IF;
        PERFORM public.exchange_settle_market(
          v_market.id, 'VOID', v_actor_id, 'REMOVE_FOOTBALL_' || md5(v_market.id)
        );
      END IF;
    END LOOP;

    ALTER TABLE public.exchange_settlements ALTER COLUMN market_id DROP NOT NULL;
    UPDATE public.exchange_settlements s SET market_id = NULL
      FROM public.exchange_markets m WHERE s.market_id = m.id AND m.sport = 'FOOTBALL';
    UPDATE public.exchange_audit_logs a SET market_id = NULL
      FROM public.exchange_markets m WHERE a.market_id = m.id AND m.sport = 'FOOTBALL';
    DELETE FROM public.exchange_events e USING public.exchange_markets m
      WHERE e.market_id = m.id AND m.sport = 'FOOTBALL';
    DELETE FROM public.exchange_matches x USING public.exchange_markets m
      WHERE x.market_id = m.id AND m.sport = 'FOOTBALL';
    DELETE FROM public.exchange_orders o USING public.exchange_markets m
      WHERE o.market_id = m.id AND m.sport = 'FOOTBALL';
    DELETE FROM public.exchange_markets WHERE sport = 'FOOTBALL';

    ALTER TABLE public.exchange_markets DROP CONSTRAINT IF EXISTS exchange_markets_sport_check;
    ALTER TABLE public.exchange_markets
      ADD CONSTRAINT exchange_markets_sport_check CHECK (sport = 'CRICKET');
  END IF;
END;
$football_exchange$;

DROP FUNCTION IF EXISTS public.football_list_bets(uuid,text,boolean);
DROP FUNCTION IF EXISTS public.football_record_goal(uuid,text,uuid);
DROP FUNCTION IF EXISTS public.football_start_due_matches();
DROP FUNCTION IF EXISTS public.football_set_market_odds(uuid,numeric,numeric,numeric,numeric,numeric,numeric,boolean,uuid);
DROP FUNCTION IF EXISTS public.football_place_bet(uuid,text,text,text,numeric,text);
DROP FUNCTION IF EXISTS public.football_settle_bets(uuid,text,uuid);

DROP TABLE IF EXISTS public.football_bets;
DROP TABLE IF EXISTS public.football_betting_markets;
DROP TABLE IF EXISTS public.football_matches;

UPDATE public.users SET role = 'DISABLED' WHERE role = 'FOOTBALL_ADMIN';

COMMIT;
