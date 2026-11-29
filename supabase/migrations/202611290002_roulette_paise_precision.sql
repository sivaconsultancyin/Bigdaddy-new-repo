-- Enable exact paise arithmetic in the durable game bet and settlement RPCs.
-- Existing balances and ledger values are not rescaled here; the preceding
-- rupee_paise_precision migration changes only NUMERIC scale.
DO $$
DECLARE
  fn text;
BEGIN
  fn := pg_get_functiondef(
    'public.place_game_bet_atomic(text,text,text,text,text,text,numeric,text,jsonb,text,bigint)'::regprocedure
  );
  fn := replace(fn, 'numeric(30,0)', 'numeric(30,2)');
  fn := replace(fn, 'numeric(30, 0)', 'numeric(30, 2)');
  fn := replace(fn, 'NUMERIC(30,0)', 'NUMERIC(30,2)');
  fn := replace(fn, 'NUMERIC(30, 0)', 'NUMERIC(30, 2)');
  fn := replace(fn, 'p_amount <> trunc(p_amount)', 'p_amount <> round(p_amount, 2)');
  fn := replace(fn, 'p_amount >= 1e30', 'p_amount >= 1e28');
  EXECUTE fn;

  fn := pg_get_functiondef(
    'public.settle_game_bet_atomic(text,text,text,text,numeric,jsonb,text,bigint)'::regprocedure
  );
  fn := replace(fn, 'numeric(30,0)', 'numeric(30,2)');
  fn := replace(fn, 'numeric(30, 0)', 'numeric(30, 2)');
  fn := replace(fn, 'NUMERIC(30,0)', 'NUMERIC(30,2)');
  fn := replace(fn, 'NUMERIC(30, 0)', 'NUMERIC(30, 2)');
  fn := replace(fn, 'p_payout <> trunc(p_payout)', 'p_payout <> round(p_payout, 2)');
  fn := replace(fn, 'p_payout >= 1e30', 'p_payout >= 1e28');
  EXECUTE fn;
END $$;
