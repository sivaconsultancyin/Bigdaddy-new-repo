-- Read-only Admin house P/L report for all directly managed Player accounts.
-- Positive Admin P/L = settled stakes minus payouts. No wallet/ledger mutation.
CREATE OR REPLACE FUNCTION public.get_admin_profit_loss(p_admin_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_result JSONB;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.users
    WHERE id = p_admin_id AND role = 'ADMIN'
  ) THEN
    RAISE EXCEPTION 'ADMIN_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;

  WITH clients AS (
    SELECT id, username, email, created_at
    FROM public.users
    WHERE parent_id = p_admin_id AND role = 'PLAYER'
  ),
  all_bets AS (
    SELECT user_id, bet_amount::NUMERIC AS amount, COALESCE(win_amount, 0)::NUMERIC AS payout,
           status::TEXT AS status, settled_at
    FROM public.aviator_bets
    WHERE user_id IN (SELECT id FROM clients)
    UNION ALL
    SELECT b.user_id, b.amount::NUMERIC AS amount, COALESCE(b.payout, 0)::NUMERIC AS payout,
           b.status::TEXT AS status, b.settled_at
    FROM public.game_bets b
    INNER JOIN public.games g ON g.id = b.game_id
    INNER JOIN public.game_rounds r ON r.id = b.round_id
    WHERE b.user_id IN (SELECT id FROM clients)
  ),
  settled AS (
    SELECT * FROM all_bets
    WHERE status IN ('WON', 'LOST') AND settled_at IS NOT NULL
  ),
  per_client AS (
    SELECT c.id, c.username, c.email, c.created_at,
           COUNT(s.user_id)::BIGINT AS settled_bets,
           COALESCE(SUM(s.amount), 0)::NUMERIC AS total_bets,
           COALESCE(SUM(s.payout), 0)::NUMERIC AS total_payout,
           COUNT(*) FILTER (WHERE s.status = 'WON')::BIGINT AS wins,
           COUNT(*) FILTER (WHERE s.status = 'LOST')::BIGINT AS losses
    FROM clients c
    LEFT JOIN settled s ON s.user_id = c.id
    GROUP BY c.id, c.username, c.email, c.created_at
  ),
  totals AS (
    SELECT COUNT(*)::BIGINT AS client_count,
           COALESCE(SUM(settled_bets), 0)::BIGINT AS settled_bets,
           COALESCE(SUM(total_bets), 0)::NUMERIC AS total_bets,
           COALESCE(SUM(total_payout), 0)::NUMERIC AS total_payout,
           COALESCE(SUM(wins), 0)::BIGINT AS wins,
           COALESCE(SUM(losses), 0)::BIGINT AS losses
    FROM per_client
  )
  SELECT jsonb_build_object(
    'summary', jsonb_build_object(
      'clientCount', totals.client_count,
      'settledBets', totals.settled_bets,
      'totalBetAmount', totals.total_bets::TEXT,
      'totalPayout', totals.total_payout::TEXT,
      'totalWins', totals.wins,
      'totalLosses', totals.losses,
      'adminProfitLoss', (totals.total_bets - totals.total_payout)::TEXT
    ),
    'clients', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'clientId', id,
        'username', username,
        'email', email,
        'joinedAt', created_at,
        'settledBets', settled_bets,
        'totalBetAmount', total_bets::TEXT,
        'totalPayout', total_payout::TEXT,
        'wins', wins,
        'losses', losses,
        'adminProfitLoss', (total_bets - total_payout)::TEXT
      ) ORDER BY (total_bets - total_payout) DESC, username ASC)
      FROM per_client
    ), '[]'::JSONB)
  )
  INTO v_result
  FROM totals;

  RETURN COALESCE(v_result, '{}'::JSONB);
END;
$function$;

REVOKE ALL ON FUNCTION public.get_admin_profit_loss(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_admin_profit_loss(TEXT) TO service_role;
