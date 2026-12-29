-- Fix Owner Tier Bonus Pool aggregate: grouped rows expose total_bonus, not bonus.
CREATE OR REPLACE FUNCTION public.get_tier_bonus_pool_summary()
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE
  v_pool public.wallets%ROWTYPE;
  v_tiers JSONB;
  v_required NUMERIC(30,2);
  v_players INTEGER;
  v_eligible_players INTEGER;
  v_total_players INTEGER;
  v_payout_completed BOOLEAN := false;
  v_week DATE := date_trunc('week', timezone('Asia/Kolkata',NOW()))::date;
BEGIN
  SELECT * INTO v_pool FROM public.wallets WHERE id='wallet-system-tier-bonus-pool';
  IF NOT FOUND THEN RAISE EXCEPTION 'TIER_BONUS_POOL_NOT_INITIALIZED'; END IF;
  SELECT EXISTS (SELECT 1 FROM public.tier_bonus_weekly_payouts WHERE payout_week=v_week)
    INTO v_payout_completed;
  SELECT COUNT(*)::INTEGER INTO v_total_players FROM public.users WHERE role='PLAYER';
  WITH totals AS (
    SELECT u.id,u.username,COALESCE(SUM(tr.amount),0)::NUMERIC(30,2) AS deposit_total
    FROM public.users u
    LEFT JOIN public.token_requests tr ON tr.requester_id=u.id
      AND tr.requester_role='PLAYER' AND tr.status='APPROVED'
    WHERE u.role='PLAYER'
    GROUP BY u.id,u.username
  ), tiered AS (
    SELECT *, CASE
      WHEN deposit_total>=2000000 THEN 11 WHEN deposit_total>=1280000 THEN 10
      WHEN deposit_total>=640000 THEN 9 WHEN deposit_total>=320000 THEN 8
      WHEN deposit_total>=160000 THEN 7 WHEN deposit_total>=80000 THEN 6
      WHEN deposit_total>=40000 THEN 5 WHEN deposit_total>=20000 THEN 4
      WHEN deposit_total>=10000 THEN 3 WHEN deposit_total>=5000 THEN 2 ELSE 1 END AS tier
    FROM totals
  ), priced AS (
    SELECT *, CASE tier WHEN 2 THEN 50 WHEN 3 THEN 100 WHEN 4 THEN 200
      WHEN 5 THEN 300 WHEN 6 THEN 500 WHEN 7 THEN 750 WHEN 8 THEN 1000
      WHEN 9 THEN 1500 WHEN 10 THEN 2000 WHEN 11 THEN 3000 ELSE 0 END::NUMERIC(30,2) AS bonus
    FROM tiered
    WHERE NOT EXISTS (
      SELECT 1 FROM public.tier_bonus_distributions d
      WHERE d.payout_week=v_week AND d.player_user_id=tiered.id
    )
  )
  SELECT COALESCE(SUM(total_bonus),0),COALESCE(SUM(player_count) FILTER (WHERE tier>=1),0)::INTEGER,
    COALESCE(SUM(player_count) FILTER (WHERE tier>=2),0)::INTEGER,
    COALESCE(jsonb_agg(jsonb_build_object('tier',tier,'playerCount',player_count,
      'bonusPerPlayer',bonus_per_player,'totalBonus',total_bonus)
      ORDER BY tier) FILTER (WHERE tier>=1),'[]'::jsonb)
  INTO v_required,v_players,v_eligible_players,v_tiers
  FROM (
    SELECT tier,COUNT(*)::INTEGER AS player_count,
      MAX(bonus) AS bonus_per_player,SUM(bonus) AS total_bonus
    FROM priced GROUP BY tier
  ) grouped;
  RETURN jsonb_build_object('poolBalance',v_pool.balance,'totalPlayers',v_total_players,
    'playersAwaitingWeeklyReview',v_players,'eligiblePlayers',v_eligible_players,
    'requiredForNextPayout',v_required,'remainingAfterPayout',v_pool.balance-v_required,
    'canDistribute',v_eligible_players>0 AND v_pool.balance>=v_required AND NOT v_payout_completed
      AND EXTRACT(ISODOW FROM timezone('Asia/Kolkata',NOW()))=7,
    'isPayoutDay',EXTRACT(ISODOW FROM timezone('Asia/Kolkata',NOW()))=7,
    'payoutCompleted',v_payout_completed,'tiers',v_tiers,
    'payoutTimeZone','Asia/Kolkata','payoutWindow','Sunday 00:00–23:59 IST (Owner confirms manually)');
END;
$function$;
