-- Add indexes for foreign-key columns that PostgreSQL does not create automatically.
-- These indexes support child-row lookups and reduce parent DELETE/UPDATE checks.
-- No rows or financial balances are modified.

CREATE INDEX IF NOT EXISTS idx_game_bets_escrow_wallet_id
  ON public.game_bets (escrow_wallet_id);

CREATE INDEX IF NOT EXISTS idx_game_bets_game_id
  ON public.game_bets (game_id);

CREATE INDEX IF NOT EXISTS idx_game_bets_lock_transaction_id
  ON public.game_bets (lock_transaction_id);

CREATE INDEX IF NOT EXISTS idx_game_bets_source_wallet_id
  ON public.game_bets (source_wallet_id);

CREATE INDEX IF NOT EXISTS idx_game_settlements_wallet_transaction_id
  ON public.game_settlements (wallet_transaction_id);

CREATE INDEX IF NOT EXISTS idx_token_requests_transaction_id
  ON public.token_requests (transaction_id);

CREATE INDEX IF NOT EXISTS idx_withdrawal_requests_lock_transaction_id
  ON public.withdrawal_requests (lock_transaction_id);

CREATE INDEX IF NOT EXISTS idx_withdrawal_requests_transaction_id
  ON public.withdrawal_requests (transaction_id);
