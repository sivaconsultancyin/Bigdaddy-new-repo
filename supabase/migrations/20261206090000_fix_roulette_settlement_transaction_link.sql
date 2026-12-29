-- Fix shared-escrow settlement linkage without changing the installed NUMERIC precision.
-- Derive the active function definition (including the existing paise precision patch)
-- and make one targeted change: link a winning settlement to its net-profit payout.
DO $body$
DECLARE
  fn text;
  old_block text := E'    END IF;\n  ELSE\n    IF v_escrow.wallet_type';
  new_block text := E'    END IF;\n    -- A shared-escrow win creates a separate net-profit transaction.\n    IF v_pool_tx_id IS NOT NULL THEN v_tx_id := v_pool_tx_id; END IF;\n  ELSE\n    IF v_escrow.wallet_type';
BEGIN
  fn := pg_get_functiondef(
    'public.settle_game_bet_atomic(text,text,text,text,numeric,jsonb,text,bigint)'::regprocedure
  );
  IF position(old_block IN fn) = 0 THEN
    RAISE EXCEPTION 'settle_game_bet_atomic settlement-link patch anchor not found';
  END IF;
  fn := replace(fn, old_block, new_block);
  IF position('IF v_pool_tx_id IS NOT NULL THEN v_tx_id := v_pool_tx_id; END IF;' IN fn) = 0 THEN
    RAISE EXCEPTION 'settle_game_bet_atomic settlement-link patch was not applied';
  END IF;
  EXECUTE fn;
END $body$;

-- Repair historical Roulette settlements without moving or changing any balances.
UPDATE public.game_settlements AS gs
SET wallet_transaction_id = payout.id
FROM public.game_bets AS gb
JOIN public.wallet_transactions AS payout
  ON payout.metadata->>'bet_id' = gb.id
 AND payout.type = 'BET_WIN_PAYOUT'
 AND payout.status = 'COMPLETED'
WHERE gs.game_bet_id = gb.id
  AND gb.game_id = 'game-roulette'
  AND gs.outcome = 'WON'
  AND gs.wallet_transaction_id IS DISTINCT FROM payout.id;
