-- BigDaddy Casino — Supabase PostgreSQL Schema
-- Run this in Supabase SQL Editor (or let the Render backend auto-create tables on startup).

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL,
  parent_id TEXT,
  referred_by TEXT,
  referral_code TEXT,
  upi_id TEXT,
  upi_qr_code TEXT,
  payment_account_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_users_parent_id ON users (parent_id);
CREATE INDEX IF NOT EXISTS idx_users_role ON users (role);
CREATE INDEX IF NOT EXISTS idx_users_role_parent_id ON users (role, parent_id);
CREATE INDEX IF NOT EXISTS idx_users_referred_by ON users (referred_by) WHERE referred_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_referral_code ON users (referral_code) WHERE referral_code IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_created_at ON users (created_at DESC);

CREATE TABLE IF NOT EXISTS public.aviator_schema_version (
  component TEXT PRIMARY KEY,
  version INTEGER NOT NULL CHECK (version >= 1),
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO public.aviator_schema_version (component, version)
VALUES ('durable_recovery', 1)
ON CONFLICT (component) DO UPDATE
SET version = GREATEST(aviator_schema_version.version, EXCLUDED.version),
    applied_at = NOW();
ALTER TABLE public.aviator_schema_version ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON public.aviator_schema_version FROM anon, authenticated;
GRANT ALL PRIVILEGES ON public.aviator_schema_version TO service_role;

CREATE TABLE IF NOT EXISTS public.aviator_rounds (
  id TEXT PRIMARY KEY,
  round_number BIGINT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('WAITING','RUNNING','CRASHED','SETTLED')),
  multiplier NUMERIC(10,2) NOT NULL DEFAULT 1.0,
  crash_multiplier NUMERIC(10,2) NOT NULL,
  waiting_ends_at_ms BIGINT,
  started_at_ms BIGINT,
  crashed_at_ms BIGINT,
  total_bets_count INTEGER NOT NULL DEFAULT 0,
  total_bet_amount NUMERIC(30,0) NOT NULL DEFAULT 0,
  tick_sequence BIGINT NOT NULL DEFAULT 0,
  server_seed TEXT NOT NULL,
  server_seed_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_aviator_rounds_status_number
  ON public.aviator_rounds(status, round_number DESC);
ALTER TABLE public.aviator_rounds ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON public.aviator_rounds FROM anon, authenticated;
GRANT ALL PRIVILEGES ON public.aviator_rounds TO service_role;

CREATE TABLE IF NOT EXISTS wallets (
  id TEXT PRIMARY KEY,
  user_id TEXT UNIQUE,
  wallet_type TEXT NOT NULL,
  game_id TEXT,
  balance NUMERIC(30, 0) NOT NULL DEFAULT 0,
  reserved_balance NUMERIC(30, 0) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_wallets_user_id ON wallets (user_id);
CREATE INDEX IF NOT EXISTS idx_wallets_type ON wallets (wallet_type);
CREATE INDEX IF NOT EXISTS idx_wallets_type_user_id ON wallets (wallet_type, user_id);
CREATE INDEX IF NOT EXISTS idx_wallets_game_id ON wallets (game_id) WHERE game_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS aviator_bets (
  id TEXT PRIMARY KEY,
  round_id TEXT NOT NULL REFERENCES public.aviator_rounds(id) ON DELETE RESTRICT,
  round_number BIGINT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  username TEXT NOT NULL,
  bet_amount NUMERIC(30,0) NOT NULL CHECK (bet_amount > 0),
  auto_cashout_multiplier NUMERIC(10,2),
  cashed_out_multiplier NUMERIC(10,2),
  win_amount NUMERIC(30,0),
  status TEXT NOT NULL CHECK (status IN ('PENDING','WON','LOST','CANCELLED')),
  idempotency_key TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  settled_at TIMESTAMPTZ,
  CHECK (auto_cashout_multiplier IS NULL OR auto_cashout_multiplier BETWEEN 1.01 AND 1000),
  CHECK (cashed_out_multiplier IS NULL OR cashed_out_multiplier >= 1.0),
  CHECK (win_amount IS NULL OR win_amount >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_aviator_bets_idempotency_key
  ON aviator_bets(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_aviator_bets_round_status
  ON aviator_bets(round_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_aviator_bets_user_created
  ON aviator_bets(user_id, created_at DESC);
ALTER TABLE aviator_bets ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON aviator_bets FROM anon, authenticated;
GRANT ALL PRIVILEGES ON aviator_bets TO service_role;

CREATE TABLE IF NOT EXISTS wallet_transactions (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  amount NUMERIC(30, 0) NOT NULL,
  source_wallet_id TEXT,
  target_wallet_id TEXT,
  status TEXT NOT NULL DEFAULT 'COMPLETED',
  metadata JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_wallet_transactions_created_at ON wallet_transactions (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wallet_transactions_type_created_at ON wallet_transactions (type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wallet_transactions_source_wallet ON wallet_transactions (source_wallet_id, created_at DESC) WHERE source_wallet_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_wallet_transactions_target_wallet ON wallet_transactions (target_wallet_id, created_at DESC) WHERE target_wallet_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_wallet_transactions_win_payout_target ON wallet_transactions (target_wallet_id, amount) WHERE type = 'BET_WIN_PAYOUT';

CREATE TABLE IF NOT EXISTS ledger_entries (
  id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL,
  wallet_id TEXT NOT NULL,
  direction TEXT NOT NULL,
  amount NUMERIC(30, 0) NOT NULL,
  balance_after NUMERIC(30, 0) NOT NULL,
  description TEXT NOT NULL,
  timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ledger_entries_wallet_id ON ledger_entries (wallet_id, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_ledger_entries_timestamp ON ledger_entries (timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_ledger_entries_transaction_id ON ledger_entries (transaction_id);
CREATE INDEX IF NOT EXISTS idx_ledger_entries_wallet_direction ON ledger_entries (wallet_id, direction, timestamp DESC);

CREATE TABLE IF NOT EXISTS token_requests (
  id TEXT PRIMARY KEY,
  requester_id TEXT NOT NULL,
  requester_username TEXT NOT NULL,
  requester_role TEXT NOT NULL,
  approver_id TEXT NOT NULL,
  approver_username TEXT NOT NULL,
  amount NUMERIC(30, 0) NOT NULL,
  status TEXT NOT NULL,
  note TEXT,
  proof_screenshot TEXT,
  decision_note TEXT,
  transaction_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_token_requests_transaction_id ON token_requests (transaction_id);
CREATE INDEX IF NOT EXISTS idx_token_requests_approver ON token_requests (approver_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_token_requests_requester ON token_requests (requester_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_token_requests_status_created_at ON token_requests (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_token_requests_approver_status ON token_requests (approver_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS withdrawal_requests (
  id TEXT PRIMARY KEY,
  requester_id TEXT NOT NULL,
  requester_username TEXT NOT NULL,
  approver_id TEXT NOT NULL,
  approver_username TEXT NOT NULL,
  super_admin_id TEXT NOT NULL,
  super_admin_username TEXT NOT NULL,
  amount NUMERIC(30, 0) NOT NULL,
  upi_number TEXT,
  upi_id TEXT,
  qr_code_image TEXT,
  note TEXT,
  status TEXT NOT NULL,
  decision_note TEXT,
  lock_transaction_id TEXT,
  transaction_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_withdrawal_requests_lock_transaction_id ON withdrawal_requests (lock_transaction_id);
CREATE INDEX IF NOT EXISTS idx_withdrawal_requests_transaction_id ON withdrawal_requests (transaction_id);
CREATE INDEX IF NOT EXISTS idx_withdrawal_requests_approver ON withdrawal_requests (approver_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_withdrawal_requests_super_admin ON withdrawal_requests (super_admin_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_withdrawal_requests_requester ON withdrawal_requests (requester_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_withdrawal_requests_status_created_at ON withdrawal_requests (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_withdrawal_requests_approver_status ON withdrawal_requests (approver_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS referral_codes (
  code TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  admin_id TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE INDEX IF NOT EXISTS idx_referral_codes_owner_user_id ON referral_codes (owner_user_id);
CREATE INDEX IF NOT EXISTS idx_referral_codes_admin_id ON referral_codes (admin_id);
CREATE INDEX IF NOT EXISTS idx_referral_codes_active ON referral_codes (active) WHERE active = TRUE;

CREATE TABLE IF NOT EXISTS games (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL,
  pool_wallet_id TEXT NOT NULL,
  pool_balance NUMERIC(30, 0) NOT NULL DEFAULT 0,
  min_bet TEXT NOT NULL,
  max_bet TEXT NOT NULL,
  description TEXT NOT NULL,
  icon_name TEXT NOT NULL,
  route TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_games_status ON games (status);
CREATE INDEX IF NOT EXISTS idx_games_pool_wallet_id ON games (pool_wallet_id);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  actor_username TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_timestamp ON audit_logs (timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_timestamp ON audit_logs (actor_id, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action_timestamp ON audit_logs (action, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_target ON audit_logs (target_type, target_id, timestamp DESC);

CREATE TABLE IF NOT EXISTS health_failures (
  id TEXT PRIMARY KEY,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  request_id TEXT NOT NULL,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  component TEXT NOT NULL,
  reason_code TEXT NOT NULL,
  reason TEXT NOT NULL,
  recovery TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_health_failures_occurred_at ON health_failures (occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_health_failures_component_occurred ON health_failures (component, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_health_failures_status_occurred ON health_failures (status_code, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_health_failures_request_id ON health_failures (request_id);


-- Database-level financial integrity. NOT VALID allows safe rollout on populated databases;
-- validate immediately after the preflight data audit.
DO $bigdaddy_constraints$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='wallets_balance_nonnegative' AND conrelid='public.wallets'::regclass) THEN
    ALTER TABLE public.wallets ADD CONSTRAINT wallets_balance_nonnegative CHECK (balance >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='wallets_reserved_balance_nonnegative' AND conrelid='public.wallets'::regclass) THEN
    ALTER TABLE public.wallets ADD CONSTRAINT wallets_reserved_balance_nonnegative CHECK (reserved_balance >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='wallets_user_id_fk' AND conrelid='public.wallets'::regclass) THEN
    ALTER TABLE public.wallets ADD CONSTRAINT wallets_user_id_fk FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE RESTRICT NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='wallets_game_id_fk' AND conrelid='public.wallets'::regclass) THEN
    ALTER TABLE public.wallets ADD CONSTRAINT wallets_game_id_fk FOREIGN KEY (game_id) REFERENCES public.games(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='games_pool_balance_nonnegative' AND conrelid='public.games'::regclass) THEN
    ALTER TABLE public.games ADD CONSTRAINT games_pool_balance_nonnegative CHECK (pool_balance >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='games_pool_wallet_id_fk' AND conrelid='public.games'::regclass) THEN
    ALTER TABLE public.games ADD CONSTRAINT games_pool_wallet_id_fk FOREIGN KEY (pool_wallet_id) REFERENCES public.wallets(id) ON DELETE RESTRICT NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='wallet_transactions_amount_positive' AND conrelid='public.wallet_transactions'::regclass) THEN
    ALTER TABLE public.wallet_transactions ADD CONSTRAINT wallet_transactions_amount_positive CHECK (amount > 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='wallet_transactions_source_wallet_fk' AND conrelid='public.wallet_transactions'::regclass) THEN
    ALTER TABLE public.wallet_transactions ADD CONSTRAINT wallet_transactions_source_wallet_fk FOREIGN KEY (source_wallet_id) REFERENCES public.wallets(id) ON DELETE RESTRICT NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='wallet_transactions_target_wallet_fk' AND conrelid='public.wallet_transactions'::regclass) THEN
    ALTER TABLE public.wallet_transactions ADD CONSTRAINT wallet_transactions_target_wallet_fk FOREIGN KEY (target_wallet_id) REFERENCES public.wallets(id) ON DELETE RESTRICT NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='ledger_entries_amount_positive' AND conrelid='public.ledger_entries'::regclass) THEN
    ALTER TABLE public.ledger_entries ADD CONSTRAINT ledger_entries_amount_positive CHECK (amount > 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='ledger_entries_balance_after_nonnegative' AND conrelid='public.ledger_entries'::regclass) THEN
    ALTER TABLE public.ledger_entries ADD CONSTRAINT ledger_entries_balance_after_nonnegative CHECK (balance_after >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='ledger_entries_transaction_fk' AND conrelid='public.ledger_entries'::regclass) THEN
    ALTER TABLE public.ledger_entries ADD CONSTRAINT ledger_entries_transaction_fk FOREIGN KEY (transaction_id) REFERENCES public.wallet_transactions(id) ON DELETE RESTRICT NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='ledger_entries_wallet_fk' AND conrelid='public.ledger_entries'::regclass) THEN
    ALTER TABLE public.ledger_entries ADD CONSTRAINT ledger_entries_wallet_fk FOREIGN KEY (wallet_id) REFERENCES public.wallets(id) ON DELETE RESTRICT NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='token_requests_amount_positive' AND conrelid='public.token_requests'::regclass) THEN
    ALTER TABLE public.token_requests ADD CONSTRAINT token_requests_amount_positive CHECK (amount > 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='token_requests_requester_fk' AND conrelid='public.token_requests'::regclass) THEN
    ALTER TABLE public.token_requests ADD CONSTRAINT token_requests_requester_fk FOREIGN KEY (requester_id) REFERENCES public.users(id) ON DELETE RESTRICT NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='token_requests_approver_fk' AND conrelid='public.token_requests'::regclass) THEN
    ALTER TABLE public.token_requests ADD CONSTRAINT token_requests_approver_fk FOREIGN KEY (approver_id) REFERENCES public.users(id) ON DELETE RESTRICT NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='token_requests_transaction_fk' AND conrelid='public.token_requests'::regclass) THEN
    ALTER TABLE public.token_requests ADD CONSTRAINT token_requests_transaction_fk FOREIGN KEY (transaction_id) REFERENCES public.wallet_transactions(id) ON DELETE RESTRICT NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='withdrawal_requests_amount_positive' AND conrelid='public.withdrawal_requests'::regclass) THEN
    ALTER TABLE public.withdrawal_requests ADD CONSTRAINT withdrawal_requests_amount_positive CHECK (amount > 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='withdrawal_requests_requester_fk' AND conrelid='public.withdrawal_requests'::regclass) THEN
    ALTER TABLE public.withdrawal_requests ADD CONSTRAINT withdrawal_requests_requester_fk FOREIGN KEY (requester_id) REFERENCES public.users(id) ON DELETE RESTRICT NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='withdrawal_requests_approver_fk' AND conrelid='public.withdrawal_requests'::regclass) THEN
    ALTER TABLE public.withdrawal_requests ADD CONSTRAINT withdrawal_requests_approver_fk FOREIGN KEY (approver_id) REFERENCES public.users(id) ON DELETE RESTRICT NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='withdrawal_requests_super_admin_fk' AND conrelid='public.withdrawal_requests'::regclass) THEN
    ALTER TABLE public.withdrawal_requests ADD CONSTRAINT withdrawal_requests_super_admin_fk FOREIGN KEY (super_admin_id) REFERENCES public.users(id) ON DELETE RESTRICT NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='withdrawal_requests_lock_transaction_fk' AND conrelid='public.withdrawal_requests'::regclass) THEN
    ALTER TABLE public.withdrawal_requests ADD CONSTRAINT withdrawal_requests_lock_transaction_fk FOREIGN KEY (lock_transaction_id) REFERENCES public.wallet_transactions(id) ON DELETE RESTRICT NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='withdrawal_requests_transaction_fk' AND conrelid='public.withdrawal_requests'::regclass) THEN
    ALTER TABLE public.withdrawal_requests ADD CONSTRAINT withdrawal_requests_transaction_fk FOREIGN KEY (transaction_id) REFERENCES public.wallet_transactions(id) ON DELETE RESTRICT NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='referral_codes_owner_user_fk' AND conrelid='public.referral_codes'::regclass) THEN
    ALTER TABLE public.referral_codes ADD CONSTRAINT referral_codes_owner_user_fk FOREIGN KEY (owner_user_id) REFERENCES public.users(id) ON DELETE RESTRICT NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='referral_codes_admin_user_fk' AND conrelid='public.referral_codes'::regclass) THEN
    ALTER TABLE public.referral_codes ADD CONSTRAINT referral_codes_admin_user_fk FOREIGN KEY (admin_id) REFERENCES public.users(id) ON DELETE RESTRICT NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='users_parent_user_fk' AND conrelid='public.users'::regclass) THEN
    ALTER TABLE public.users ADD CONSTRAINT users_parent_user_fk FOREIGN KEY (parent_id) REFERENCES public.users(id) ON DELETE RESTRICT NOT VALID;
  END IF;
END;
$bigdaddy_constraints$;

ALTER TABLE public.wallets VALIDATE CONSTRAINT wallets_balance_nonnegative;
ALTER TABLE public.wallets VALIDATE CONSTRAINT wallets_reserved_balance_nonnegative;
ALTER TABLE public.wallets VALIDATE CONSTRAINT wallets_user_id_fk;
ALTER TABLE public.wallets VALIDATE CONSTRAINT wallets_game_id_fk;
ALTER TABLE public.games VALIDATE CONSTRAINT games_pool_balance_nonnegative;
ALTER TABLE public.games VALIDATE CONSTRAINT games_pool_wallet_id_fk;
ALTER TABLE public.wallet_transactions VALIDATE CONSTRAINT wallet_transactions_amount_positive;
ALTER TABLE public.wallet_transactions VALIDATE CONSTRAINT wallet_transactions_source_wallet_fk;
ALTER TABLE public.wallet_transactions VALIDATE CONSTRAINT wallet_transactions_target_wallet_fk;
ALTER TABLE public.ledger_entries VALIDATE CONSTRAINT ledger_entries_amount_positive;
ALTER TABLE public.ledger_entries VALIDATE CONSTRAINT ledger_entries_balance_after_nonnegative;
ALTER TABLE public.ledger_entries VALIDATE CONSTRAINT ledger_entries_transaction_fk;
ALTER TABLE public.ledger_entries VALIDATE CONSTRAINT ledger_entries_wallet_fk;
ALTER TABLE public.token_requests VALIDATE CONSTRAINT token_requests_amount_positive;
ALTER TABLE public.token_requests VALIDATE CONSTRAINT token_requests_requester_fk;
ALTER TABLE public.token_requests VALIDATE CONSTRAINT token_requests_approver_fk;
ALTER TABLE public.token_requests VALIDATE CONSTRAINT token_requests_transaction_fk;
ALTER TABLE public.withdrawal_requests VALIDATE CONSTRAINT withdrawal_requests_amount_positive;
ALTER TABLE public.withdrawal_requests VALIDATE CONSTRAINT withdrawal_requests_requester_fk;
ALTER TABLE public.withdrawal_requests VALIDATE CONSTRAINT withdrawal_requests_approver_fk;
ALTER TABLE public.withdrawal_requests VALIDATE CONSTRAINT withdrawal_requests_super_admin_fk;
ALTER TABLE public.withdrawal_requests VALIDATE CONSTRAINT withdrawal_requests_lock_transaction_fk;
ALTER TABLE public.withdrawal_requests VALIDATE CONSTRAINT withdrawal_requests_transaction_fk;
ALTER TABLE public.referral_codes VALIDATE CONSTRAINT referral_codes_owner_user_fk;
ALTER TABLE public.referral_codes VALIDATE CONSTRAINT referral_codes_admin_user_fk;
ALTER TABLE public.users VALIDATE CONSTRAINT users_parent_user_fk;

-- The app uses its own server-verified JWTs. Supabase Auth clients must not access
-- private casino records directly; the backend connects with the postgres/service role.
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.token_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.withdrawal_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referral_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.games ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.health_failures ENABLE ROW LEVEL SECURITY;

REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;


-- Atomic wallet transfers over the Supabase HTTPS Data API.
-- All balance changes, transaction/idempotency row, and double-entry ledger rows
-- are committed in one PostgreSQL transaction inside this SECURITY DEFINER RPC.

CREATE OR REPLACE FUNCTION public.execute_wallet_transfer(
  p_transaction_id text,
  p_idempotency_key text,
  p_type text,
  p_amount numeric,
  p_source_wallet_id text,
  p_target_wallet_id text,
  p_metadata jsonb,
  p_timestamp timestamptz,
  p_debit_entry_id text,
  p_debit_description text,
  p_credit_entry_id text,
  p_credit_description text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_existing public.wallet_transactions%ROWTYPE;
  v_source public.wallets%ROWTYPE;
  v_target public.wallets%ROWTYPE;
  v_debit public.ledger_entries%ROWTYPE;
  v_credit public.ledger_entries%ROWTYPE;
  v_amount numeric(30,0);
  v_aviator_bet jsonb;
  v_aviator_update jsonb;
  v_existing_bet public.aviator_bets%ROWTYPE;
BEGIN
  IF p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) = 0 OR length(p_idempotency_key) > 200 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY' USING ERRCODE = 'P0001';
  END IF;
  IF p_transaction_id IS NULL OR length(p_transaction_id) = 0 OR p_type IS NULL OR length(p_type) = 0 THEN
    RAISE EXCEPTION 'INVALID_TRANSACTION' USING ERRCODE = 'P0001';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount <> trunc(p_amount) OR p_amount >= 1e30 THEN
    RAISE EXCEPTION 'INVALID_TRANSFER_AMOUNT' USING ERRCODE = 'P0001';
  END IF;
  IF p_source_wallet_id IS NULL OR p_target_wallet_id IS NULL OR p_target_wallet_id = p_source_wallet_id THEN
    RAISE EXCEPTION 'INVALID_WALLET_PAIR' USING ERRCODE = 'P0001';
  END IF;
  v_amount := p_amount::numeric(30,0);

  -- Serialize even requests targeting different wallets when the same key is reused.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_idempotency_key, 0));

  SELECT * INTO v_existing
  FROM public.wallet_transactions
  WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing.type IS DISTINCT FROM p_type
       OR v_existing.amount IS DISTINCT FROM v_amount
       OR v_existing.source_wallet_id IS DISTINCT FROM p_source_wallet_id
       OR v_existing.target_wallet_id IS DISTINCT FROM p_target_wallet_id
       OR COALESCE(v_existing.metadata, '{}'::jsonb) IS DISTINCT FROM COALESCE(p_metadata, '{}'::jsonb) THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_REQUEST' USING ERRCODE = 'P0001';
    END IF;

    -- Refresh the returned balances under row locks so duplicate retries never
    -- return a stale balance from a concurrent, different transfer.
    PERFORM 1
    FROM public.wallets
    WHERE id = p_target_wallet_id OR (p_source_wallet_id IS NOT NULL AND id = p_source_wallet_id)
    ORDER BY id
    FOR UPDATE;
    IF p_source_wallet_id IS NOT NULL THEN
      SELECT * INTO v_source FROM public.wallets WHERE id = p_source_wallet_id;
    END IF;
    SELECT * INTO v_target FROM public.wallets WHERE id = p_target_wallet_id;
    SELECT * INTO v_debit FROM public.ledger_entries
      WHERE transaction_id = v_existing.id AND direction = 'DEBIT' LIMIT 1;
    SELECT * INTO v_credit FROM public.ledger_entries
      WHERE transaction_id = v_existing.id AND direction = 'CREDIT' LIMIT 1;
    IF v_debit.id IS NULL OR v_credit.id IS NULL OR v_source.id IS NULL OR v_target.id IS NULL THEN
      RAISE EXCEPTION 'IDEMPOTENT_TRANSACTION_HAS_INCOMPLETE_LEDGER_OR_WALLETS' USING ERRCODE = 'P0001';
    END IF;

    -- An Aviator escrow lock and its durable bet row must always exist together.
    IF p_type = 'BET_ESCROW_LOCK' AND COALESCE(p_metadata, '{}'::jsonb) ? 'aviator_bet' THEN
      SELECT * INTO v_existing_bet
      FROM public.aviator_bets
      WHERE id = p_metadata->'aviator_bet'->>'id';
      IF NOT FOUND THEN
        RAISE EXCEPTION 'IDEMPOTENT_AVIATOR_LOCK_MISSING_BET_RECORD' USING ERRCODE = 'P0001';
      END IF;
    END IF;

    IF COALESCE(p_metadata, '{}'::jsonb) ? 'aviator_bet_update' THEN
      v_aviator_update := p_metadata->'aviator_bet_update';
      SELECT * INTO v_existing_bet
      FROM public.aviator_bets
      WHERE id = v_aviator_update->>'id';
      IF NOT FOUND OR v_existing_bet.status IS DISTINCT FROM v_aviator_update->>'status' THEN
        RAISE EXCEPTION 'IDEMPOTENT_AVIATOR_SETTLEMENT_STATE_MISMATCH' USING ERRCODE = 'P0001';
      END IF;
    END IF;

    RETURN jsonb_build_object(
      'duplicate', true,
      'transaction', to_jsonb(v_existing),
      'sourceWallet', CASE WHEN p_source_wallet_id IS NULL THEN NULL ELSE to_jsonb(v_source) END,
      'targetWallet', to_jsonb(v_target),
      'debitEntry', CASE WHEN v_debit.id IS NULL THEN NULL ELSE to_jsonb(v_debit) END,
      'creditEntry', CASE WHEN v_credit.id IS NULL THEN NULL ELSE to_jsonb(v_credit) END
    );
  END IF;

  -- Lock both wallet rows in deterministic order to avoid deadlocks.
  PERFORM 1
  FROM public.wallets
  WHERE id = p_target_wallet_id OR (p_source_wallet_id IS NOT NULL AND id = p_source_wallet_id)
  ORDER BY id
  FOR UPDATE;

  IF p_source_wallet_id IS NOT NULL THEN
    SELECT * INTO v_source FROM public.wallets WHERE id = p_source_wallet_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'SOURCE_WALLET_NOT_FOUND' USING ERRCODE = 'P0001';
    END IF;
    IF v_source.balance < v_amount THEN
      RAISE EXCEPTION 'INSUFFICIENT_FUNDS' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  SELECT * INTO v_target FROM public.wallets WHERE id = p_target_wallet_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'TARGET_WALLET_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;

  IF p_source_wallet_id IS NOT NULL THEN
    UPDATE public.wallets
      SET balance = balance - v_amount, updated_at = COALESCE(p_timestamp, NOW())
      WHERE id = p_source_wallet_id
      RETURNING * INTO v_source;

  END IF;

  UPDATE public.wallets
    SET balance = balance + v_amount, updated_at = COALESCE(p_timestamp, NOW())
    WHERE id = p_target_wallet_id
    RETURNING * INTO v_target;

  INSERT INTO public.wallet_transactions (
    id, idempotency_key, type, amount, source_wallet_id, target_wallet_id,
    status, metadata, created_at
  ) VALUES (
    p_transaction_id, p_idempotency_key, p_type, v_amount, p_source_wallet_id,
    p_target_wallet_id, 'COMPLETED', COALESCE(p_metadata, '{}'::jsonb),
    COALESCE(p_timestamp, NOW())
  ) RETURNING * INTO v_existing;

  IF p_source_wallet_id IS NOT NULL THEN
    INSERT INTO public.ledger_entries (
      id, transaction_id, wallet_id, direction, amount, balance_after, description, timestamp
    ) VALUES (
      p_debit_entry_id, p_transaction_id, p_source_wallet_id, 'DEBIT',
      v_amount, v_source.balance, COALESCE(p_debit_description, 'Wallet transfer debit'),
      COALESCE(p_timestamp, NOW())
    ) RETURNING * INTO v_debit;
  END IF;

  INSERT INTO public.ledger_entries (
    id, transaction_id, wallet_id, direction, amount, balance_after, description, timestamp
  ) VALUES (
    p_credit_entry_id, p_transaction_id, p_target_wallet_id, 'CREDIT',
    v_amount, v_target.balance, COALESCE(p_credit_description, 'Wallet transfer credit'),
    COALESCE(p_timestamp, NOW())
  ) RETURNING * INTO v_credit;

  -- Persist the Aviator bet in the same transaction as the escrow debit and ledger.
  IF p_type = 'BET_ESCROW_LOCK' AND COALESCE(p_metadata, '{}'::jsonb) ? 'aviator_bet' THEN
    v_aviator_bet := p_metadata->'aviator_bet';
    IF v_aviator_bet->>'id' IS NULL
       OR v_aviator_bet->>'round_id' IS NULL
       OR v_aviator_bet->>'user_id' IS NULL
       OR v_aviator_bet->>'username' IS NULL
       OR (v_aviator_bet->>'bet_amount')::numeric IS DISTINCT FROM v_amount
       OR (v_aviator_bet->>'status') IS DISTINCT FROM 'PENDING'
       OR v_source.user_id IS DISTINCT FROM v_aviator_bet->>'user_id'
       OR v_target.wallet_type IS DISTINCT FROM 'ESCROW' THEN
      RAISE EXCEPTION 'INVALID_ATOMIC_AVIATOR_BET_PAYLOAD' USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO public.aviator_bets (
      id, round_id, round_number, user_id, username, bet_amount,
      auto_cashout_multiplier, status, idempotency_key, created_at, updated_at
    ) VALUES (
      v_aviator_bet->>'id',
      v_aviator_bet->>'round_id',
      (v_aviator_bet->>'round_number')::bigint,
      v_aviator_bet->>'user_id',
      v_aviator_bet->>'username',
      v_amount,
      NULLIF(v_aviator_bet->>'auto_cashout_multiplier', '')::numeric,
      'PENDING',
      NULLIF(v_aviator_bet->>'idempotency_key', ''),
      COALESCE((v_aviator_bet->>'created_at')::timestamptz, NOW()),
      NOW()
    );
  END IF;

  -- Commit the bet terminal state in the same transaction as its final wallet movement.
  IF COALESCE(p_metadata, '{}'::jsonb) ? 'aviator_bet_update' THEN
    v_aviator_update := p_metadata->'aviator_bet_update';
    IF v_aviator_update->>'status' NOT IN ('WON','LOST','CANCELLED') THEN
      RAISE EXCEPTION 'INVALID_AVIATOR_SETTLEMENT_STATUS' USING ERRCODE = 'P0001';
    END IF;
    UPDATE public.aviator_bets
      SET status = v_aviator_update->>'status',
          cashed_out_multiplier = NULLIF(v_aviator_update->>'cashed_out_multiplier', '')::numeric,
          win_amount = NULLIF(v_aviator_update->>'win_amount', '')::numeric,
          updated_at = COALESCE(p_timestamp, NOW()),
          settled_at = COALESCE(p_timestamp, NOW())
      WHERE id = v_aviator_update->>'id' AND status = 'PENDING'
      RETURNING * INTO v_existing_bet;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'AVIATOR_BET_NOT_PENDING_FOR_SETTLEMENT' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Keep game pool denormalized balances in sync with their authoritative wallets.
  UPDATE public.games AS g
    SET pool_balance = w.balance
    FROM public.wallets AS w
    WHERE g.pool_wallet_id = w.id
      AND w.id IN (p_target_wallet_id, COALESCE(p_source_wallet_id, p_target_wallet_id));

  RETURN jsonb_build_object(
    'duplicate', false,
    'transaction', to_jsonb(v_existing),
    'sourceWallet', CASE WHEN p_source_wallet_id IS NULL THEN NULL ELSE to_jsonb(v_source) END,
    'targetWallet', to_jsonb(v_target),
    'debitEntry', CASE WHEN v_debit.id IS NULL THEN NULL ELSE to_jsonb(v_debit) END,
    'creditEntry', to_jsonb(v_credit)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.execute_wallet_transfer(text,text,text,numeric,text,text,jsonb,timestamptz,text,text,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.execute_wallet_transfer(text,text,text,numeric,text,text,jsonb,timestamptz,text,text,text,text) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.execute_wallet_transfer(text,text,text,numeric,text,text,jsonb,timestamptz,text,text,text,text) TO service_role;

-- Supabase Auth identity mapping for existing BigDaddy application users.
-- Preserve BigDaddy TEXT user IDs; Supabase Auth UUIDs are separate identities.
-- No wallet, bet, ledger, referral, or audit identifiers are changed.

CREATE TABLE IF NOT EXISTS public.big_daddy_auth_identities (
  bigdaddy_user_id TEXT PRIMARY KEY
    REFERENCES public.users(id) ON DELETE CASCADE,
  supabase_auth_user_id UUID NOT NULL UNIQUE
    REFERENCES auth.users(id) ON DELETE CASCADE,
  migrated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_big_daddy_auth_identities_auth_user
  ON public.big_daddy_auth_identities (supabase_auth_user_id);

ALTER TABLE public.big_daddy_auth_identities ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON public.big_daddy_auth_identities FROM anon, authenticated;
GRANT ALL PRIVILEGES ON public.big_daddy_auth_identities TO service_role;

COMMENT ON TABLE public.big_daddy_auth_identities IS
  'Maps immutable BigDaddy application user IDs to Supabase Auth UUIDs; server-only access.';
