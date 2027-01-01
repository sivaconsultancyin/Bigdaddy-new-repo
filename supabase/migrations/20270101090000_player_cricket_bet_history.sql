-- Single bounded query for a player's cricket bet history across all matches.
CREATE OR REPLACE FUNCTION public.cricket_list_player_bets(p_user_id text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(jsonb_agg(to_jsonb(history_row) ORDER BY history_row.created_at DESC), '[]'::jsonb)
  FROM (
    SELECT b.id, b.match_id, m.team_a, m.team_b,
           b.selection, b.bet_side, b.market_type, b.odds,
           b.stake, b.potential_return, b.status, b.created_at, b.settled_at
    FROM public.cricket_virtual_bets b
    LEFT JOIN public.cricket_matches m ON m.id = b.match_id
    WHERE b.user_id = p_user_id
    ORDER BY b.created_at DESC
    LIMIT 500
  ) AS history_row;
$$;

REVOKE ALL ON FUNCTION public.cricket_list_player_bets(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cricket_list_player_bets(text) TO service_role;
NOTIFY pgrst, 'reload schema';
