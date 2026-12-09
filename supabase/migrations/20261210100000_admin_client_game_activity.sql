-- Admin-scoped, source-backed game activity for one directly managed player.
-- Read-only reporting: this function does not mutate wallets, bets, settlements or ledger rows.
CREATE OR REPLACE FUNCTION public.get_admin_client_game_activity(
  p_admin_id TEXT,
  p_client_id TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_result JSONB;
BEGIN
  IF p_admin_id IS NULL OR p_client_id IS NULL OR NOT EXISTS (
    SELECT 1
    FROM public.users
    WHERE id = p_client_id
      AND parent_id = p_admin_id
      AND role = 'PLAYER'
  ) THEN
    RAISE EXCEPTION 'CLIENT_NOT_MANAGED_BY_ADMIN' USING ERRCODE = 'P0001';
  END IF;

  WITH all_bets AS (
    SELECT
      'aviator'::TEXT AS game_code,
      'Aviator'::TEXT AS game_name,
      id::TEXT AS bet_id,
      round_number::BIGINT AS round_number,
      bet_amount::NUMERIC AS amount,
      COALESCE(win_amount, 0)::NUMERIC AS payout,
      status::TEXT AS status,
      created_at,
      settled_at,
      jsonb_build_object(
        'autoCashoutMultiplier', auto_cashout_multiplier,
        'cashedOutMultiplier', cashed_out_multiplier
      ) AS bet_data
    FROM public.aviator_bets
    WHERE user_id = p_client_id

    UNION ALL

    SELECT
      g.code::TEXT AS game_code,
      g.name::TEXT AS game_name,
      b.id::TEXT AS bet_id,
      r.round_number::BIGINT AS round_number,
      b.amount::NUMERIC AS amount,
      COALESCE(b.payout, 0)::NUMERIC AS payout,
      b.status::TEXT AS status,
      b.created_at,
      b.settled_at,
      COALESCE(b.bet_data, '{}'::JSONB) AS bet_data
    FROM public.game_bets b
    INNER JOIN public.games g ON g.id = b.game_id
    INNER JOIN public.game_rounds r ON r.id = b.round_id
    WHERE b.user_id = p_client_id
  ),
  settled AS (
    SELECT *
    FROM all_bets
    WHERE status IN ('WON', 'LOST')
      AND settled_at IS NOT NULL
  ),
  totals AS (
    SELECT
      COUNT(*)::BIGINT AS total_bets,
      COALESCE(SUM(amount), 0)::NUMERIC AS total_bet_amount,
      COALESCE(SUM(payout), 0)::NUMERIC AS total_payout,
      COUNT(*) FILTER (WHERE status = 'WON')::BIGINT AS total_wins,
      COUNT(*) FILTER (WHERE status = 'LOST')::BIGINT AS total_losses
    FROM settled
  ),
  game_totals AS (
    SELECT
      game_code,
      MAX(game_name) AS game_name,
      COUNT(*)::BIGINT AS total_bets,
      COALESCE(SUM(amount), 0)::NUMERIC AS total_bet_amount,
      COALESCE(SUM(payout), 0)::NUMERIC AS total_payout,
      COUNT(*) FILTER (WHERE status = 'WON')::BIGINT AS wins,
      COUNT(*) FILTER (WHERE status = 'LOST')::BIGINT AS losses
    FROM settled
    GROUP BY game_code
  ),
  game_catalog AS (
    SELECT code AS game_code, name AS game_name
    FROM public.games
    WHERE code IN ('aviator', 'roulette', 'dice', 'dragon-tiger', 'andar-bahar')
  ),
  recent AS (
    SELECT *
    FROM all_bets
    ORDER BY created_at DESC, bet_id DESC
    LIMIT 50
  )
  SELECT jsonb_build_object(
    'summary', jsonb_build_object(
      'totalBets', totals.total_bets,
      'totalBetAmount', totals.total_bet_amount::TEXT,
      'totalPayout', totals.total_payout::TEXT,
      'totalWins', totals.total_wins,
      'totalLosses', totals.total_losses,
      'netProfitLoss', (totals.total_payout - totals.total_bet_amount)::TEXT
    ),
    'games', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'gameCode', catalog.game_code,
          'gameName', catalog.game_name,
          'totalBets', COALESCE(totals.total_bets, 0),
          'totalBetAmount', COALESCE(totals.total_bet_amount, 0)::TEXT,
          'totalPayout', COALESCE(totals.total_payout, 0)::TEXT,
          'wins', COALESCE(totals.wins, 0),
          'losses', COALESCE(totals.losses, 0),
          'netProfitLoss', (COALESCE(totals.total_payout, 0) - COALESCE(totals.total_bet_amount, 0))::TEXT
        ) ORDER BY catalog.game_code
      )
      FROM game_catalog catalog
      LEFT JOIN game_totals totals ON totals.game_code = catalog.game_code
    ), '[]'::JSONB),
    'recentBets', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'id', bet_id,
          'gameCode', game_code,
          'gameName', game_name,
          'roundNumber', round_number,
          'amount', amount::TEXT,
          'payout', payout::TEXT,
          'status', status,
          'createdAt', created_at,
          'settledAt', settled_at,
          'betData', bet_data
        ) ORDER BY created_at DESC, bet_id DESC
      )
      FROM recent
    ), '[]'::JSONB)
  )
  INTO v_result
  FROM totals;

  RETURN COALESCE(v_result, '{}'::JSONB);
END;
$function$;

REVOKE ALL ON FUNCTION public.get_admin_client_game_activity(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_admin_client_game_activity(TEXT, TEXT) TO service_role;
