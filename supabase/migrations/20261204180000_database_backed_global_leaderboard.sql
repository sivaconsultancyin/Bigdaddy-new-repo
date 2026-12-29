-- Leaderboard reads committed payouts from the durable ledger so all games
-- (including settlements performed through settle_game_bet_atomic) are counted.
CREATE OR REPLACE FUNCTION public.get_global_player_leaderboard()
RETURNS TABLE (
  user_id TEXT,
  username TEXT,
  created_at TIMESTAMPTZ,
  total_winnings TEXT,
  win_count INTEGER
)
LANGUAGE SQL
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT
    u.id AS user_id,
    u.username,
    u.created_at,
    COALESCE(SUM(wt.amount), 0)::TEXT AS total_winnings,
    COUNT(DISTINCT COALESCE(wt.metadata->>'bet_id', wt.metadata->>'betId', wt.id))::INTEGER AS win_count
  FROM public.users u
  LEFT JOIN public.wallets w ON w.user_id = u.id
  LEFT JOIN public.wallet_transactions wt
    ON wt.target_wallet_id = w.id
   AND wt.type = 'BET_WIN_PAYOUT'
   AND wt.status = 'COMPLETED'
  WHERE u.role = 'PLAYER'
  GROUP BY u.id, u.username, u.created_at
  ORDER BY
    COALESCE(SUM(wt.amount), 0) DESC,
    COUNT(DISTINCT COALESCE(wt.metadata->>'bet_id', wt.metadata->>'betId', wt.id)) DESC,
    u.created_at ASC,
    u.username ASC;
$$;

REVOKE ALL ON FUNCTION public.get_global_player_leaderboard() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_global_player_leaderboard() TO service_role;
