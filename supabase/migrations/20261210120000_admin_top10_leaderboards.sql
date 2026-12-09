-- Read-only Admin leaderboard: Today (IST) and All Time, across all games.
-- Rankings use player net P/L = settled payout - settled stake.
CREATE OR REPLACE FUNCTION public.get_admin_top10_leaderboards(p_admin_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_result JSONB;
  v_today_start TIMESTAMPTZ := (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata');
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.users WHERE id = p_admin_id AND role = 'ADMIN'
  ) THEN
    RAISE EXCEPTION 'ADMIN_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;

  WITH clients AS (
    SELECT id, username FROM public.users
    WHERE parent_id = p_admin_id AND role = 'PLAYER'
  ),
  all_bets AS (
    SELECT user_id, bet_amount::NUMERIC AS amount, COALESCE(win_amount, 0)::NUMERIC AS payout,
           status::TEXT AS status, settled_at
    FROM public.aviator_bets
    WHERE user_id IN (SELECT id FROM clients)
    UNION ALL
    -- Durable game_bets amounts are stored as integer paise; normalize to rupees
    -- so the API returns decimal rupee strings consistently with aviator_bets.
    SELECT b.user_id, (b.amount::NUMERIC / 100), (COALESCE(b.payout, 0)::NUMERIC / 100),
           b.status::TEXT, b.settled_at
    FROM public.game_bets b
    WHERE b.user_id IN (SELECT id FROM clients)
  ),
  periods AS (
    SELECT 'allTime'::TEXT AS period, * FROM all_bets
    WHERE status IN ('WON', 'LOST') AND settled_at IS NOT NULL
    UNION ALL
    SELECT 'today'::TEXT AS period, * FROM all_bets
    WHERE status IN ('WON', 'LOST') AND settled_at >= v_today_start
      AND settled_at IS NOT NULL
  ),
  per_player AS (
    SELECT p.period, c.id AS player_id, c.username,
           COUNT(*)::BIGINT AS settled_bets,
           COUNT(*) FILTER (WHERE p.status = 'WON')::BIGINT AS wins,
           COUNT(*) FILTER (WHERE p.status = 'LOST')::BIGINT AS losses,
           SUM(p.amount)::NUMERIC AS total_bet_amount,
           SUM(p.payout)::NUMERIC AS total_payout,
           (SUM(p.payout) - SUM(p.amount))::NUMERIC AS net_profit_loss
    FROM periods p
    INNER JOIN clients c ON c.id = p.user_id
    GROUP BY p.period, c.id, c.username
  ),
  rankings AS (
    SELECT period,
      COALESCE(jsonb_agg(jsonb_build_object(
        'playerId', player_id, 'username', username, 'settledBets', settled_bets,
        'wins', wins, 'losses', losses, 'totalBetAmount', total_bet_amount::TEXT,
        'totalPayout', total_payout::TEXT, 'netProfitLoss', net_profit_loss::TEXT
      ) ORDER BY net_profit_loss DESC, username ASC) FILTER (WHERE net_profit_loss > 0)
      , '[]'::JSONB) AS winners,
      COALESCE(jsonb_agg(jsonb_build_object(
        'playerId', player_id, 'username', username, 'settledBets', settled_bets,
        'wins', wins, 'losses', losses, 'totalBetAmount', total_bet_amount::TEXT,
        'totalPayout', total_payout::TEXT, 'netProfitLoss', net_profit_loss::TEXT
      ) ORDER BY net_profit_loss ASC, username ASC) FILTER (WHERE net_profit_loss < 0)
      , '[]'::JSONB) AS losers
    FROM per_player
    GROUP BY period
  )
  SELECT jsonb_build_object(
    'today', COALESCE((SELECT jsonb_build_object(
      'winners', winners, 'losers', losers
    ) FROM rankings WHERE period = 'today'), jsonb_build_object('winners','[]'::JSONB,'losers','[]'::JSONB)),
    'allTime', COALESCE((SELECT jsonb_build_object(
      'winners', winners, 'losers', losers
    ) FROM rankings WHERE period = 'allTime'), jsonb_build_object('winners','[]'::JSONB,'losers','[]'::JSONB))
  ) INTO v_result
  FROM (SELECT 1) seed;

  -- Limit each ranking to ten rows after deterministic ordering.
  SELECT jsonb_build_object(
    'today', jsonb_build_object(
      'winners', COALESCE((SELECT jsonb_agg(value) FROM (
        SELECT value FROM jsonb_array_elements(v_result #> '{today,winners}') WITH ORDINALITY x(value, ord) ORDER BY ord LIMIT 10
      ) q), '[]'::JSONB),
      'losers', COALESCE((SELECT jsonb_agg(value) FROM (
        SELECT value FROM jsonb_array_elements(v_result #> '{today,losers}') WITH ORDINALITY x(value, ord) ORDER BY ord LIMIT 10
      ) q), '[]'::JSONB)
    ),
    'allTime', jsonb_build_object(
      'winners', COALESCE((SELECT jsonb_agg(value) FROM (
        SELECT value FROM jsonb_array_elements(v_result #> '{allTime,winners}') WITH ORDINALITY x(value, ord) ORDER BY ord LIMIT 10
      ) q), '[]'::JSONB),
      'losers', COALESCE((SELECT jsonb_agg(value) FROM (
        SELECT value FROM jsonb_array_elements(v_result #> '{allTime,losers}') WITH ORDINALITY x(value, ord) ORDER BY ord LIMIT 10
      ) q), '[]'::JSONB)
    )
  ) INTO v_result;

  RETURN COALESCE(v_result, '{}'::JSONB);
END;
$function$;

REVOKE ALL ON FUNCTION public.get_admin_top10_leaderboards(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_admin_top10_leaderboards(TEXT) TO service_role;
