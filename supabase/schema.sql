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
