-- Preserve all existing rupee balances exactly while allowing paise.
-- This changes numeric scale only; it does NOT multiply or divide stored values.
DO $body$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('wallets','balance'),('wallets','reserved_balance'),
      ('wallet_transactions','amount'),
      ('ledger_entries','amount'),('ledger_entries','balance_after'),
      ('token_requests','amount'),('withdrawal_requests','amount'),
      ('games','pool_balance'),
      ('aviator_rounds','total_bet_amount'),
      ('aviator_bets','bet_amount'),('aviator_bets','win_amount'),
      ('game_bets','amount'),('game_bets','payout'),
      ('game_settlements','payout')
    ) AS cols(table_name,column_name)
  LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema='public' AND information_schema.columns.table_name=r.table_name
        AND information_schema.columns.column_name=r.column_name
        AND data_type IN ('numeric','decimal')
    ) THEN
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I TYPE numeric(30,2) USING %I::numeric(30,2)',
        r.table_name,r.column_name,r.column_name);
    END IF;
  END LOOP;
END $body$;

-- Update the installed atomic transfer function without changing its locking,
-- idempotency, ledger, escrow or settlement behavior.
DO $body$
DECLARE fn text;
BEGIN
  fn := pg_get_functiondef(
    'public.execute_wallet_transfer(text,text,text,numeric,text,text,jsonb,timestamptz,text,text,text,text)'::regprocedure
  );
  fn := replace(fn, 'v_amount numeric(30,0);', 'v_amount numeric(30,2);');
  fn := replace(fn, 'v_amount numeric(30, 0);', 'v_amount numeric(30, 2);');
  fn := replace(fn, 'p_amount <= 0 OR p_amount <> trunc(p_amount) OR p_amount >= 1e30',
                   'p_amount <= 0 OR p_amount <> round(p_amount, 2) OR p_amount >= 1e28');
  fn := replace(fn, 'p_amount::numeric(30,0)', 'p_amount::numeric(30,2)');
  fn := replace(fn, 'p_amount::numeric(30, 0)', 'p_amount::numeric(30, 2)');
  fn := replace(fn, 'p_amount >= 1e30', 'p_amount >= 1e28');
  IF position('v_amount numeric(30,2)' IN fn) = 0
     OR position('p_amount <> round(p_amount, 2)' IN fn) = 0
     OR position('p_amount::numeric(30,2)' IN fn) = 0 THEN
    RAISE EXCEPTION 'execute_wallet_transfer precision patch did not match the installed function definition';
  END IF;
  EXECUTE fn;
END $body$;
