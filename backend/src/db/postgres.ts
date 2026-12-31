import { Pool, PoolClient } from 'pg';
import {
  AuditLog,
  AviatorBet,
  GameInfo,
  LedgerEntry,
  TokenRequest,
  Wallet,
  WalletTransaction,
  WithdrawalRequest,
} from '../../../shared/src/types';
import {
  mapAuditLogRow,
  mapGameRow,
  mapHealthFailureRow,
  mapLedgerRow,
  mapReferralCodeRow,
  mapTokenRequestRow,
  mapTransactionRow,
  mapUserRow,
  mapWalletRow,
  mapWithdrawalRequestRow,
} from './mappers';
import { SupabaseHttpsStore } from './supabase-https';

import type { User } from '../../../shared/src/types';

export interface StoredUserRecord extends User {
  passwordHash: string;
}

export interface ReferralCodeRecord {
  code: string;
  ownerUserId: string;
  adminId: string;
  active: boolean;
}

export interface AtomicWalletTransferInput {
  transaction: WalletTransaction;
  debitEntry?: LedgerEntry;
  creditEntry: LedgerEntry;
}

export interface AtomicWalletTransferResult {
  transaction: WalletTransaction;
  sourceWallet?: Wallet;
  targetWallet: Wallet;
  debitEntry?: LedgerEntry;
  creditEntry: LedgerEntry;
}

export interface LedgerHistoryCursor {
  timestamp: string;
  id: string;
}

export interface StorageSnapshot {
  users: StoredUserRecord[];
  wallets: Wallet[];
  transactions: WalletTransaction[];
  ledger: LedgerEntry[];
  tokenRequests: TokenRequest[];
  withdrawalRequests: WithdrawalRequest[];
  referralCodes: ReferralCodeRecord[];
  games: GameInfo[];
  auditLogs: AuditLog[];
  /** True when durable transaction or ledger history exists, even if not hydrated. */
  hasFinancialHistory?: boolean;
  /** True when token requests exist, without hydrating their full records at startup. */
  hasTokenRequests?: boolean;
}

export interface AviatorRoundRecord {
  id: string;
  roundNumber: number;
  status: string;
  multiplier: number;
  crashMultiplier: number;
  algorithmVersion?: 'HMAC_V1' | 'RANGE_70_20_10_V1';
  waitingEndsAtMs: number | null;
  startedAtMs: number | null;
  crashedAtMs: number | null;
  totalBetsCount: number;
  totalBetAmount: string;
  tickSequence: number;
  serverSeed: string;
  serverSeedHash: string;
  createdAt: string;
  updatedAt: string;
}

export interface AviatorEngineConfig {
  activeEngine: 'HMAC_V1' | 'RANGE_70_20_10_V1' | 'NONE';
  updatedBy: string | null;
  updatedByUsername: string | null;
  updatedAt: string;
}

export interface DurableGameRoundRecord {
  id: string;
  gameId: string;
  engineKey: 'ROULETTE' | 'DICE' | 'DRAGON_TIGER' | 'ANDAR_BAHAR' | 'AVIATOR';
  roundNumber: number;
  status: 'WAITING' | 'RUNNING' | 'SETTLING' | 'SETTLED' | 'CANCELLED';
  state: Record<string, unknown>;
  startsAt?: string | null;
  bettingClosesAt?: string | null;
  endsAt?: string | null;
  updatedAt?: string;
}

export interface DurableGameBetInput {
  id: string;
  gameId: string;
  roundId: string;
  userId: string;
  sourceWalletId: string;
  escrowWalletId: string;
  amount: string;
  idempotencyKey: string;
  betData: Record<string, unknown>;
  workerId: string;
  fencingToken: number;
}

export interface DurableGameSettlementInput {
  id: string;
  betId: string;
  idempotencyKey: string;
  outcome: 'WON' | 'LOST' | 'CANCELLED';
  payout: string;
  resultData: Record<string, unknown>;
  workerId: string;
  fencingToken: number;
}

export interface HealthFailureRecord {
  id: string;
  occurredAt: string;
  requestId: string;
  method: string;
  path: string;
  statusCode: number;
  durationMs: number;
  component: string;
  reasonCode: string;
  reason: string;
  recovery: string;
}

function resolveDatabaseUrl(): string {
  return String(
    process.env.DATABASE_URL ||
      process.env.SUPABASE_DB_URL ||
      process.env.SUPABASE_DATABASE_URL ||
      ''
  ).trim();
}

function shouldUseSsl(connectionString: string): boolean | { rejectUnauthorized: true } {
  let hostname = '';
  try {
    hostname = new URL(connectionString).hostname.toLowerCase();
  } catch {
    // Invalid connection strings are rejected by pg; do not weaken TLS on parse failure.
  }

  const isLocalhost = ['localhost', '127.0.0.1', '::1'].includes(hostname);
  if (
    isLocalhost &&
    (process.env.PGSSLMODE === 'disable' || /[?&]sslmode=disable(?:&|$)/i.test(connectionString))
  ) {
    return false;
  }

  // Verify the server certificate for every remote PostgreSQL connection.
  return { rejectUnauthorized: true };
}

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS users (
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_users_parent_id ON users (parent_id)`,
  `CREATE INDEX IF NOT EXISTS idx_users_role ON users (role)`,
  `CREATE INDEX IF NOT EXISTS idx_users_role_parent_id ON users (role, parent_id)`,
  `CREATE INDEX IF NOT EXISTS idx_users_referred_by ON users (referred_by) WHERE referred_by IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_users_referral_code ON users (referral_code) WHERE referral_code IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_users_created_at ON users (created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS aviator_rounds (
    id TEXT PRIMARY KEY,
    round_number BIGINT NOT NULL UNIQUE,
    status TEXT NOT NULL CHECK (status IN ('WAITING','RUNNING','CRASHED','SETTLED')),
    multiplier NUMERIC(10,2) NOT NULL DEFAULT 1.0,
    crash_multiplier NUMERIC(10,2) NOT NULL,
    waiting_ends_at_ms BIGINT,
    started_at_ms BIGINT,
    crashed_at_ms BIGINT,
    total_bets_count INTEGER NOT NULL DEFAULT 0,
    total_bet_amount NUMERIC(30, 2) NOT NULL DEFAULT 0,
    tick_sequence BIGINT NOT NULL DEFAULT 0,
    server_seed TEXT NOT NULL,
    server_seed_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_aviator_rounds_status_number ON aviator_rounds(status, round_number DESC)`,
  `CREATE TABLE IF NOT EXISTS wallets (
    id TEXT PRIMARY KEY,
    user_id TEXT UNIQUE,
    wallet_type TEXT NOT NULL,
    game_id TEXT,
    balance NUMERIC(30, 2) NOT NULL DEFAULT 0,
    reserved_balance NUMERIC(30, 2) NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_wallets_user_id ON wallets (user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_wallets_type ON wallets (wallet_type)`,
  `CREATE INDEX IF NOT EXISTS idx_wallets_type_user_id ON wallets (wallet_type, user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_wallets_game_id ON wallets (game_id) WHERE game_id IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS wallet_transactions (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    type TEXT NOT NULL,
    amount NUMERIC(30, 2) NOT NULL,
    source_wallet_id TEXT,
    target_wallet_id TEXT,
    status TEXT NOT NULL DEFAULT 'COMPLETED',
    metadata JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_wallet_transactions_created_at ON wallet_transactions (created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_wallet_transactions_type_created_at ON wallet_transactions (type, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_wallet_transactions_source_wallet ON wallet_transactions (source_wallet_id, created_at DESC) WHERE source_wallet_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_wallet_transactions_target_wallet ON wallet_transactions (target_wallet_id, created_at DESC) WHERE target_wallet_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_wallet_transactions_win_payout_target ON wallet_transactions (target_wallet_id, amount) WHERE type = 'BET_WIN_PAYOUT'`,
  `CREATE TABLE IF NOT EXISTS aviator_bets (
    id TEXT PRIMARY KEY,
    round_id TEXT NOT NULL REFERENCES aviator_rounds(id) ON DELETE RESTRICT,
    round_number BIGINT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    username TEXT NOT NULL,
    bet_amount NUMERIC(30, 2) NOT NULL CHECK (bet_amount > 0),
    auto_cashout_multiplier NUMERIC(10,2),
    cashed_out_multiplier NUMERIC(10,2),
    win_amount NUMERIC(30, 2),
    status TEXT NOT NULL CHECK (status IN ('PENDING','WON','LOST','CANCELLED')),
    idempotency_key TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    settled_at TIMESTAMPTZ
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_aviator_bets_idempotency_key ON aviator_bets(idempotency_key) WHERE idempotency_key IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_aviator_bets_round_status ON aviator_bets(round_id, status, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_aviator_bets_user_created ON aviator_bets(user_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS ledger_entries (
    id TEXT PRIMARY KEY,
    transaction_id TEXT NOT NULL,
    wallet_id TEXT NOT NULL,
    direction TEXT NOT NULL,
    amount NUMERIC(30, 2) NOT NULL,
    balance_after NUMERIC(30, 2) NOT NULL,
    description TEXT NOT NULL,
    timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_ledger_entries_wallet_id ON ledger_entries (wallet_id, timestamp DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_ledger_entries_timestamp ON ledger_entries (timestamp DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_ledger_entries_transaction_id ON ledger_entries (transaction_id)`,
  `CREATE INDEX IF NOT EXISTS idx_ledger_entries_wallet_direction ON ledger_entries (wallet_id, direction, timestamp DESC)`,
  `CREATE TABLE IF NOT EXISTS token_requests (
    id TEXT PRIMARY KEY,
    requester_id TEXT NOT NULL,
    requester_username TEXT NOT NULL,
    requester_role TEXT NOT NULL,
    approver_id TEXT NOT NULL,
    approver_username TEXT NOT NULL,
    amount NUMERIC(30, 2) NOT NULL,
    status TEXT NOT NULL,
    note TEXT,
    proof_screenshot TEXT,
    decision_note TEXT,
    transaction_id TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at TIMESTAMPTZ
  )`,
  `CREATE INDEX IF NOT EXISTS idx_token_requests_approver ON token_requests (approver_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_token_requests_requester ON token_requests (requester_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_token_requests_status_created_at ON token_requests (status, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_token_requests_approver_status ON token_requests (approver_id, status, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS withdrawal_requests (
    id TEXT PRIMARY KEY,
    requester_id TEXT NOT NULL,
    requester_username TEXT NOT NULL,
    approver_id TEXT NOT NULL,
    approver_username TEXT NOT NULL,
    super_admin_id TEXT NOT NULL,
    super_admin_username TEXT NOT NULL,
    amount NUMERIC(30, 2) NOT NULL,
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_withdrawal_requests_approver ON withdrawal_requests (approver_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_withdrawal_requests_super_admin ON withdrawal_requests (super_admin_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_withdrawal_requests_requester ON withdrawal_requests (requester_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_withdrawal_requests_status_created_at ON withdrawal_requests (status, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_withdrawal_requests_approver_status ON withdrawal_requests (approver_id, status, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS referral_codes (
    code TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL,
    admin_id TEXT NOT NULL,
    active BOOLEAN NOT NULL DEFAULT TRUE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_referral_codes_owner_user_id ON referral_codes (owner_user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_referral_codes_admin_id ON referral_codes (admin_id)`,
  `CREATE INDEX IF NOT EXISTS idx_referral_codes_active ON referral_codes (active) WHERE active = TRUE`,
  `CREATE TABLE IF NOT EXISTS games (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    code TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL,
    pool_wallet_id TEXT NOT NULL,
    pool_balance NUMERIC(30, 2) NOT NULL DEFAULT 0,
    min_bet TEXT NOT NULL,
    max_bet TEXT NOT NULL,
    description TEXT NOT NULL,
    icon_name TEXT NOT NULL,
    route TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_games_status ON games (status)`,
  `CREATE INDEX IF NOT EXISTS idx_games_pool_wallet_id ON games (pool_wallet_id)`,
  `CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    actor_id TEXT NOT NULL,
    actor_username TEXT NOT NULL,
    actor_role TEXT NOT NULL,
    action TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_audit_logs_timestamp ON audit_logs (timestamp DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_timestamp ON audit_logs (actor_id, timestamp DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_audit_logs_action_timestamp ON audit_logs (action, timestamp DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_audit_logs_target ON audit_logs (target_type, target_id, timestamp DESC)`,
  `CREATE TABLE IF NOT EXISTS health_failures (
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_health_failures_occurred_at ON health_failures (occurred_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_health_failures_component_occurred ON health_failures (component, occurred_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_health_failures_status_occurred ON health_failures (status_code, occurred_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_health_failures_request_id ON health_failures (request_id)`,
  `
  -- Database-level financial integrity constraints and API privilege hardening.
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

  ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.aviator_rounds ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.wallets ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.wallet_transactions ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.aviator_bets ENABLE ROW LEVEL SECURITY;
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
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role
`,
];

class SupabasePostgresStore {
  private pool: Pool | null = null;
  private ready = false;
  private writeQueue: Promise<void> = Promise.resolve();

  public isConfigured(): boolean {
    return resolveDatabaseUrl().length > 0;
  }

  public isReady(): boolean {
    return this.ready && this.pool !== null;
  }

  private getPool(): Pool {
    if (this.pool) return this.pool;
    const connectionString = resolveDatabaseUrl();
    if (!connectionString) {
      throw new Error('DATABASE_URL is not configured');
    }
    this.pool = new Pool({
      connectionString,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 15000,
      ssl: shouldUseSsl(connectionString),
    });
    this.pool.on('error', (err) => {
      console.error('Unexpected Supabase PostgreSQL pool error:', err.message);
    });
    return this.pool;
  }

  public async connectAndEnsureSchema(): Promise<boolean> {
    if (!this.isConfigured()) {
      this.ready = false;
      return false;
    }

    const pool = this.getPool();
    const client = await pool.connect();
    try {
      for (const stmt of SCHEMA_STATEMENTS) {
        await client.query(stmt);
      }
      this.ready = true;
      return true;
    } finally {
      client.release();
    }
  }

  public async checkConnection(): Promise<boolean> {
    if (!this.isConfigured()) return false;
    try {
      const pool = this.getPool();
      await pool.query('SELECT 1');
      this.ready = true;
      return true;
    } catch {
      return false;
    }
  }

  public async fetchGlobalLeaderboardStats(): Promise<Array<{ user_id: string; username: string; created_at: string; total_winnings: string; win_count: number }>> {
    if (!this.isReady()) throw new Error('GAME_DATABASE_NOT_READY');
    const result = await this.getPool().query(
      `SELECT u.id AS user_id, u.username, u.created_at,
              COALESCE(SUM(wt.amount), 0)::text AS total_winnings,
              COUNT(DISTINCT COALESCE(wt.metadata->>'bet_id', wt.metadata->>'betId', wt.id))::int AS win_count
       FROM public.users u
       LEFT JOIN public.wallets w ON w.user_id = u.id
       LEFT JOIN public.wallet_transactions wt
         ON wt.target_wallet_id = w.id
        AND wt.type = 'BET_WIN_PAYOUT'
        AND wt.status = 'COMPLETED'
       WHERE u.role = 'PLAYER'
       GROUP BY u.id, u.username, u.created_at
       ORDER BY COALESCE(SUM(wt.amount), 0) DESC,
                COUNT(DISTINCT COALESCE(wt.metadata->>'bet_id', wt.metadata->>'betId', wt.id)) DESC,
                u.created_at ASC, u.username ASC`
    );
    return result.rows;
  }

  public async fetchWalletById(walletId: string): Promise<Wallet | null> {
    if (!this.isReady()) return null;
    const result = await this.getPool().query(
      `SELECT id, user_id, wallet_type, game_id, balance, reserved_balance, created_at, updated_at
       FROM public.wallets WHERE id = $1 LIMIT 1`,
      [walletId]
    );
    return result.rows[0] ? mapWalletRow(result.rows[0]) : null;
  }

  public async fetchLedgerEntries(
    walletId?: string,
    limit = 100,
    cursor?: LedgerHistoryCursor
  ): Promise<LedgerEntry[]> {
    if (!this.isReady()) throw new Error('LEDGER_DATABASE_NOT_READY');
    const safeLimit = Math.min(100, Math.max(1, Math.trunc(limit) || 1));
    const filters: string[] = [];
    const values: unknown[] = [];
    if (walletId) {
      values.push(walletId);
      filters.push(`wallet_id = $${values.length}`);
    }
    if (cursor) {
      values.push(cursor.timestamp, cursor.id);
      filters.push(`(timestamp, id) < ($${values.length - 1}::timestamptz, $${values.length})`);
    }
    values.push(safeLimit);
    const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
    const result = await this.getPool().query(
      `SELECT id, transaction_id, wallet_id, direction, amount, balance_after, description, timestamp
       FROM public.ledger_entries
       ${where}
       ORDER BY timestamp DESC, id DESC
       LIMIT $${values.length}`,
      values
    );
    return result.rows.map(mapLedgerRow);
  }

  public async fetchAuthorizedTokenRequests(userId: string, role: string): Promise<TokenRequest[]> {
    if (!this.isReady()) throw new Error('DATABASE_NOT_READY');
    const result = role === 'OWNER'
      ? await this.getPool().query(
          `SELECT id, requester_id, requester_username, requester_role, approver_id, approver_username,
                  amount, status, note, proof_screenshot, decision_note, transaction_id, created_at, resolved_at
           FROM public.token_requests
           ORDER BY created_at DESC, id DESC`
        )
      : role === 'PLAYER'
        ? await this.getPool().query(
            `SELECT id, requester_id, requester_username, requester_role, approver_id, approver_username,
                    amount, status, note, proof_screenshot, decision_note, transaction_id, created_at, resolved_at
             FROM public.token_requests
             WHERE requester_id = $1
             ORDER BY created_at DESC, id DESC`,
            [userId]
          )
        : await this.getPool().query(
            `SELECT id, requester_id, requester_username, requester_role, approver_id, approver_username,
                    amount, status, note, proof_screenshot, decision_note, transaction_id, created_at, resolved_at
             FROM public.token_requests
             WHERE approver_id = $1 OR requester_id = $1
             ORDER BY created_at DESC, id DESC`,
            [userId]
          );
    return result.rows.map(mapTokenRequestRow);
  }

  public async loadSnapshot(options: { includeFinancialHistory?: boolean } = {}): Promise<StorageSnapshot | null> {
    if (!this.isReady()) return null;
    const pool = this.getPool();

    const usersRes = await pool.query(
      `SELECT id, username, email, password_hash, role, parent_id, referred_by, referral_code,
              upi_id, payment_account_name, is_active, created_at, updated_at
       FROM users`
    );
    const walletsRes = await pool.query(
      `SELECT id, user_id, wallet_type, game_id, balance, reserved_balance, created_at, updated_at
       FROM wallets`
    );

    const includeFinancialHistory = options.includeFinancialHistory !== false;
    const [
      historyExistsRes,
      tokenExistsRes,
      txRes,
      ledgerRes,
      tokenReqRes,
      wdReqRes,
      referralRes,
      gamesRes,
      auditRes,
    ] = await Promise.all([
      pool.query(
        `SELECT
           EXISTS (SELECT 1 FROM public.wallet_transactions) OR
           EXISTS (SELECT 1 FROM public.ledger_entries) AS has_financial_history`
      ),
      pool.query('SELECT EXISTS (SELECT 1 FROM public.token_requests) AS has_token_requests'),
      includeFinancialHistory
        ? pool.query(
            `SELECT id, idempotency_key, type, amount, source_wallet_id, target_wallet_id, status, metadata, created_at
             FROM wallet_transactions
             ORDER BY created_at ASC`
          )
        : Promise.resolve({ rows: [] }),
      includeFinancialHistory
        ? pool.query(
            `SELECT id, transaction_id, wallet_id, direction, amount, balance_after, description, timestamp
             FROM ledger_entries
             ORDER BY timestamp ASC`
          )
        : Promise.resolve({ rows: [] }),
      pool.query(
        `SELECT id, requester_id, requester_username, requester_role, approver_id, approver_username,
                amount, status, note, proof_screenshot, decision_note, transaction_id, created_at, resolved_at
         FROM token_requests
         ORDER BY created_at ASC`
      ),
      pool.query(
        `SELECT id, requester_id, requester_username, approver_id, approver_username, super_admin_id,
                super_admin_username, amount, upi_number, upi_id, qr_code_image, note, status,
                decision_note, lock_transaction_id, transaction_id, created_at, resolved_at
         FROM withdrawal_requests
         ORDER BY created_at ASC`
      ),
      pool.query(`SELECT code, owner_user_id, admin_id, active FROM referral_codes`),
      pool.query(
        `SELECT id, name, code, status, pool_wallet_id, pool_balance, min_bet, max_bet, description, icon_name, route
         FROM games`
      ),
      pool.query(
        `SELECT id, actor_id, actor_username, actor_role, action, target_type, target_id, details, timestamp
         FROM audit_logs
         ORDER BY timestamp DESC
         LIMIT 500`
      ),
    ]);

    return {
      users: usersRes.rows.map(mapUserRow),
      wallets: walletsRes.rows.map(mapWalletRow),
      transactions: txRes.rows.map(mapTransactionRow),
      ledger: ledgerRes.rows.map(mapLedgerRow),
      withdrawalRequests: wdReqRes.rows.map(mapWithdrawalRequestRow),
      referralCodes: referralRes.rows.map(mapReferralCodeRow),
      games: gamesRes.rows.map(mapGameRow),
      auditLogs: auditRes.rows.map(mapAuditLogRow),
      hasFinancialHistory: Boolean(historyExistsRes.rows[0]?.has_financial_history),
      hasTokenRequests: Boolean(tokenExistsRes.rows[0]?.has_token_requests),
    };
  }

  public async seedInitialState(snapshot: StorageSnapshot): Promise<void> {
    if (!this.isReady()) return;
    await this.withTransaction(async (client) => {
      for (const u of snapshot.users) {
        await this.upsertUser(client, u);
      }
      for (const w of snapshot.wallets) {
        await this.upsertWallet(client, w);
      }
      for (const g of snapshot.games) {
        await this.upsertGame(client, g);
      }
      for (const ref of snapshot.referralCodes) {
        await client.query(
          `INSERT INTO referral_codes (code, owner_user_id, admin_id, active)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (code) DO NOTHING`,
          [ref.code, ref.ownerUserId, ref.adminId, ref.active]
        );
      }
      for (const tx of snapshot.transactions) {
        await this.insertTransaction(client, tx);
      }
      for (const entry of snapshot.ledger) {
        await this.insertLedgerEntry(client, entry);
      }
      for (const req of snapshot.tokenRequests) {
        await this.upsertTokenRequestWithClient(client, req);
      }
      for (const wd of snapshot.withdrawalRequests) {
        await this.upsertWithdrawalRequestWithClient(client, wd);
      }
      for (const log of snapshot.auditLogs) {
        await this.insertAuditLogWithClient(client, log);
      }
    });
  }

  private enqueue(label: string, fn: () => Promise<void>) {
    if (!this.isReady()) return;
    this.writeQueue = this.writeQueue
      .then(() => fn())
      .catch((err) => {
        console.error(`Supabase persistence failed (${label}):`, err instanceof Error ? err.message : String(err));
      });
  }

  private async withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const pool = this.getPool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  private async upsertUser(client: PoolClient, u: StoredUserRecord) {
    await client.query(
      `INSERT INTO users (
        id, username, email, password_hash, role, parent_id, referred_by, referral_code,
        upi_id, upi_qr_code, payment_account_name, created_at, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
      ON CONFLICT (id) DO UPDATE SET
        upi_id = EXCLUDED.upi_id,
        upi_qr_code = EXCLUDED.upi_qr_code,
        payment_account_name = EXCLUDED.payment_account_name,
        updated_at = EXCLUDED.updated_at`,
      [
        u.id,
        u.username,
        u.email,
        u.passwordHash,
        u.role,
        u.parentId ?? null,
        u.referredBy ?? null,
        u.referralCode ?? null,
        u.upiId ?? null,
        u.upiQrCode ?? null,
        u.paymentAccountName ?? null,
        u.createdAt,
        u.updatedAt,
      ]
    );
  }

  private async upsertWallet(client: PoolClient, w: Wallet) {
    await client.query(
      `INSERT INTO wallets (
        id, user_id, wallet_type, game_id, balance, reserved_balance, created_at, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (id) DO UPDATE SET
        balance = EXCLUDED.balance,
        reserved_balance = EXCLUDED.reserved_balance,
        updated_at = EXCLUDED.updated_at`,
      [
        w.id,
        w.userId ?? null,
        w.walletType,
        w.gameId ?? null,
        w.balance,
        w.reservedBalance,
        w.createdAt,
        w.updatedAt,
      ]
    );
  }

  private async upsertGame(client: PoolClient, g: GameInfo) {
    await client.query(
      `INSERT INTO games (
        id, name, code, status, pool_wallet_id, pool_balance, min_bet, max_bet, description, icon_name, route
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
      ON CONFLICT (id) DO UPDATE SET
        pool_balance = EXCLUDED.pool_balance,
        status = EXCLUDED.status`,
      [
        g.id,
        g.name,
        g.code,
        g.status,
        g.poolWalletId,
        g.poolBalance,
        g.minBet,
        g.maxBet,
        g.description,
        g.iconName,
        g.route,
      ]
    );
  }

  private async insertTransaction(client: PoolClient, tx: WalletTransaction) {
    await client.query(
      `INSERT INTO wallet_transactions (
        id, idempotency_key, type, amount, source_wallet_id, target_wallet_id, status, metadata, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      ON CONFLICT (id) DO NOTHING`,
      [
        tx.id,
        tx.idempotencyKey,
        tx.type,
        tx.amount,
        tx.sourceWalletId ?? null,
        tx.targetWalletId ?? null,
        tx.status,
        tx.metadata ? JSON.stringify(tx.metadata) : null,
        tx.createdAt,
      ]
    );
  }

  private async insertLedgerEntry(client: PoolClient, entry: LedgerEntry) {
    await client.query(
      `INSERT INTO ledger_entries (
        id, transaction_id, wallet_id, direction, amount, balance_after, description, timestamp
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (id) DO NOTHING`,
      [
        entry.id,
        entry.transactionId,
        entry.walletId,
        entry.direction,
        entry.amount,
        entry.balanceAfter,
        entry.description,
        entry.timestamp,
      ]
    );
  }

  private async upsertTokenRequestWithClient(client: PoolClient, req: TokenRequest) {
    await client.query(
      `INSERT INTO token_requests (
        id, requester_id, requester_username, requester_role, approver_id, approver_username,
        amount, status, note, proof_screenshot, decision_note, transaction_id, created_at, resolved_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
      ON CONFLICT (id) DO UPDATE SET
        status = EXCLUDED.status,
        decision_note = EXCLUDED.decision_note,
        transaction_id = EXCLUDED.transaction_id,
        resolved_at = EXCLUDED.resolved_at`,
      [
        req.id,
        req.requesterId,
        req.requesterUsername,
        req.requesterRole,
        req.approverId,
        req.approverUsername,
        req.amount,
        req.status,
        req.note ?? null,
        req.proofScreenshot ?? null,
        req.decisionNote ?? null,
        req.transactionId ?? null,
        req.createdAt,
        req.resolvedAt ?? null,
      ]
    );
  }

  private async upsertWithdrawalRequestWithClient(client: PoolClient, wd: WithdrawalRequest) {
    await client.query(
      `INSERT INTO withdrawal_requests (
        id, requester_id, requester_username, approver_id, approver_username,
        super_admin_id, super_admin_username, amount, upi_number, upi_id, qr_code_image,
        note, status, decision_note, lock_transaction_id, transaction_id, created_at, resolved_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
      ON CONFLICT (id) DO UPDATE SET
        status = EXCLUDED.status,
        decision_note = EXCLUDED.decision_note,
        transaction_id = EXCLUDED.transaction_id,
        resolved_at = EXCLUDED.resolved_at`,
      [
        wd.id,
        wd.requesterId,
        wd.requesterUsername,
        wd.approverId,
        wd.approverUsername,
        wd.superAdminId,
        wd.superAdminUsername,
        wd.amount,
        wd.upiNumber ?? null,
        wd.upiId ?? null,
        wd.qrCodeImage ?? null,
        wd.note ?? null,
        wd.status,
        wd.decisionNote ?? null,
        wd.lockTransactionId ?? null,
        wd.transactionId ?? null,
        wd.createdAt,
        wd.resolvedAt ?? null,
      ]
    );
  }

  private async insertAuditLogWithClient(client: PoolClient, log: AuditLog) {
    await client.query(
      `INSERT INTO audit_logs (
        id, actor_id, actor_username, actor_role, action, target_type, target_id, details, timestamp
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      ON CONFLICT (id) DO NOTHING`,
      [
        log.id,
        log.actorId,
        log.actorUsername,
        log.actorRole,
        log.action,
        log.targetType,
        log.targetId,
        JSON.stringify(log.details || {}),
        log.timestamp,
      ]
    );
  }

  public async executeAtomicTransfer(params: AtomicWalletTransferInput): Promise<AtomicWalletTransferResult> {
    return this.withTransaction(async (client) => {
      const tx = params.transaction;
      const result = await client.query(
        `SELECT public.execute_wallet_transfer(
          $1::text, $2::text, $3::text, $4::numeric, $5::text, $6::text,
          $7::jsonb, $8::timestamptz, $9::text, $10::text, $11::text, $12::text
        ) AS result`,
        [
          tx.id,
          tx.idempotencyKey,
          tx.type,
          tx.amount,
          tx.sourceWalletId ?? null,
          tx.targetWalletId,
          JSON.stringify(tx.metadata ?? {}),
          tx.createdAt,
          params.debitEntry?.id ?? null,
          params.debitEntry?.description ?? null,
          params.creditEntry.id,
          params.creditEntry.description,
        ]
      );
      const payload = result.rows[0]?.result;
      if (!payload?.transaction || !payload?.targetWallet || !payload?.creditEntry) {
        throw new Error('ATOMIC_WALLET_RPC_INVALID_RESPONSE');
      }
      return {
        transaction: mapTransactionRow(payload.transaction),
        sourceWallet: payload.sourceWallet ? mapWalletRow(payload.sourceWallet) : undefined,
        targetWallet: mapWalletRow(payload.targetWallet),
        debitEntry: payload.debitEntry ? mapLedgerRow(payload.debitEntry) : undefined,
        creditEntry: mapLedgerRow(payload.creditEntry),
      };
    });
  }

  public persistTransfer(params: {
    transaction: WalletTransaction;
    sourceWallet?: Wallet;
    targetWallet: Wallet;
    debitEntry?: LedgerEntry;
    creditEntry: LedgerEntry;
    updatedGames: GameInfo[];
  }) {
    const snapshot = {
      transaction: { ...params.transaction },
      sourceWallet: params.sourceWallet ? { ...params.sourceWallet } : undefined,
      targetWallet: { ...params.targetWallet },
      debitEntry: params.debitEntry ? { ...params.debitEntry } : undefined,
      creditEntry: { ...params.creditEntry },
      updatedGames: params.updatedGames.map((g) => ({ ...g })),
    };

    this.enqueue('transfer', async () => {
      await this.withTransaction(async (client) => {
        if (snapshot.sourceWallet) {
          await client.query(
            `UPDATE wallets SET balance = $1, updated_at = $2 WHERE id = $3`,
            [snapshot.sourceWallet.balance, snapshot.sourceWallet.updatedAt, snapshot.sourceWallet.id]
          );
        }
        await client.query(
          `UPDATE wallets SET balance = $1, updated_at = $2 WHERE id = $3`,
          [snapshot.targetWallet.balance, snapshot.targetWallet.updatedAt, snapshot.targetWallet.id]
        );
        await this.insertTransaction(client, snapshot.transaction);
        if (snapshot.debitEntry) {
          await this.insertLedgerEntry(client, snapshot.debitEntry);
        }
        await this.insertLedgerEntry(client, snapshot.creditEntry);
        for (const g of snapshot.updatedGames) {
          await client.query(`UPDATE games SET pool_balance = $1 WHERE id = $2`, [g.poolBalance, g.id]);
        }
      });
    });
  }

  public persistUserCreated(params: {
    user: StoredUserRecord;
    wallet?: Wallet;
    referral?: ReferralCodeRecord;
  }) {
    const snapshot = {
      user: { ...params.user },
      wallet: params.wallet ? { ...params.wallet } : undefined,
      referral: params.referral ? { ...params.referral } : undefined,
    };

    this.enqueue('user-created', async () => {
      await this.withTransaction(async (client) => {
        await this.upsertUser(client, snapshot.user);
        if (snapshot.wallet) await this.upsertWallet(client, snapshot.wallet);
        if (snapshot.referral) {
          await client.query(
            `INSERT INTO referral_codes (code, owner_user_id, admin_id, active)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (code) DO NOTHING`,
            [
              snapshot.referral.code,
              snapshot.referral.ownerUserId,
              snapshot.referral.adminId,
              snapshot.referral.active,
            ]
          );
        }
      });
    });
  }

  public async fetchUserPaymentQr(userId: string): Promise<string | null> {
    if (!this.isReady()) throw new Error('DATABASE_NOT_READY');
    const result = await this.getPool().query(
      'SELECT upi_qr_code FROM users WHERE id = $1 LIMIT 1',
      [userId]
    );
    return typeof result.rows[0]?.upi_qr_code === 'string' ? result.rows[0].upi_qr_code : null;
  }

  public async persistUserPassword(userId: string, passwordHash: string, updatedAt: string): Promise<void> {
    if (!this.isReady()) throw new Error('DATABASE_NOT_READY');
    await this.writeQueue;
    await this.getPool().query(
      'UPDATE users SET password_hash = $1, updated_at = $2 WHERE id = $3',
      [passwordHash, updatedAt, userId]
    );
  }

  public async persistUserStatus(userId: string, isActive: boolean, updatedAt: string): Promise<void> {
    if (!this.isReady()) throw new Error('DATABASE_NOT_READY');
    await this.writeQueue;
    await this.getPool().query(
      'UPDATE users SET is_active = $1, updated_at = $2 WHERE id = $3',
      [isActive, updatedAt, userId]
    );
  }

  public persistUserPaymentDetails(user: StoredUserRecord) {
    const snapshot = { ...user };
    this.enqueue('user-payment-details', async () => {
      const pool = this.getPool();
      await pool.query(
        `UPDATE users
         SET upi_id = $1, upi_qr_code = COALESCE($2, upi_qr_code), payment_account_name = $3, is_active = $4, updated_at = $5
         WHERE id = $6`,
        [
          snapshot.upiId ?? null,
          snapshot.upiQrCode ?? null,
          snapshot.paymentAccountName ?? null,
          snapshot.isActive !== false,
          snapshot.updatedAt,
          snapshot.id,
        ]
      );
    });
  }

  public persistTokenRequest(request: TokenRequest) {
    const snapshot = { ...request };
    this.enqueue('token-request', async () => {
      await this.withTransaction(async (client) => {
        await this.upsertTokenRequestWithClient(client, snapshot);
      });
    });
  }

  public async persistTokenRequestAndWait(request: TokenRequest): Promise<void> {
    if (!this.isReady()) throw new Error('DATABASE_NOT_READY');
    await this.writeQueue;
    const snapshot = { ...request };
    await this.withTransaction(async (client) => {
      await this.upsertTokenRequestWithClient(client, snapshot);
    });
  }

  public persistWithdrawalRequest(request: WithdrawalRequest) {
    const snapshot = { ...request };
    this.enqueue('withdrawal-request', async () => {
      await this.withTransaction(async (client) => {
        await this.upsertWithdrawalRequestWithClient(client, snapshot);
      });
    });
  }

  public persistAuditLog(log: AuditLog) {
    const snapshot = { ...log };
    this.enqueue('audit-log', async () => {
      await this.withTransaction(async (client) => {
        await this.insertAuditLogWithClient(client, snapshot);
      });
    });
  }

  public persistHealthFailure(event: HealthFailureRecord) {
    const snapshot = { ...event };
    this.enqueue('health-failure', async () => {
      const pool = this.getPool();
      await pool.query(
        `INSERT INTO health_failures (
          id, occurred_at, request_id, method, path, status_code, duration_ms, component, reason_code, reason, recovery
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        ON CONFLICT (id) DO NOTHING`,
        [
          snapshot.id,
          snapshot.occurredAt,
          snapshot.requestId,
          snapshot.method,
          snapshot.path,
          snapshot.statusCode,
          snapshot.durationMs,
          snapshot.component,
          snapshot.reasonCode,
          snapshot.reason,
          snapshot.recovery,
        ]
      );
    });
  }

  public async assertAviatorSchemaVersion(): Promise<void> {
    if (!this.isReady()) throw new Error('AVIATOR_DATABASE_NOT_READY');
    const result = await this.getPool().query(
      `SELECT version FROM aviator_schema_version WHERE component = 'durable_recovery' LIMIT 1`
    );
    if (Number(result.rows[0]?.version || 0) < 1) {
      throw new Error('AVIATOR_DURABLE_RECOVERY_MIGRATION_REQUIRED: apply 202611270002_aviator_durable_recovery.sql');
    }
    const engineSwitch = await this.getPool().query(
      `SELECT version FROM aviator_schema_version WHERE component = 'engine_switch' LIMIT 1`
    );
    if (Number(engineSwitch.rows[0]?.version || 0) < 1) {
      throw new Error('AVIATOR_ENGINE_SWITCH_MIGRATION_REQUIRED: apply 20261130165255_aviator_engine_switch.sql');
    }
  }

  public async getAviatorEngineConfig(): Promise<AviatorEngineConfig> {
    if (!this.isReady()) throw new Error('AVIATOR_DATABASE_NOT_READY');
    const result = await this.getPool().query(
      `SELECT active_engine, updated_by, updated_by_username, updated_at FROM public.aviator_engine_config WHERE id = 1 LIMIT 1`
    );
    const row = result.rows[0];
    if (!row) throw new Error('AVIATOR_ENGINE_CONFIG_MISSING: apply 20261130165255_aviator_engine_switch.sql');
    return {
      activeEngine: String(row.active_engine) as AviatorEngineConfig['activeEngine'],
      updatedBy: row.updated_by == null ? null : String(row.updated_by),
      updatedByUsername: row.updated_by_username == null ? null : String(row.updated_by_username),
      updatedAt: new Date(row.updated_at).toISOString(),
    };
  }

  public async setAviatorEngineConfig(activeEngine: AviatorEngineConfig['activeEngine'], actorId: string, actorUsername: string): Promise<AviatorEngineConfig> {
    if (!this.isReady()) throw new Error('AVIATOR_DATABASE_NOT_READY');
    const result = await this.getPool().query(
      `SELECT public.set_aviator_engine_config($1,$2,$3) AS config`,
      [activeEngine, actorId, actorUsername]
    );
    const row = result.rows[0]?.config;
    if (!row?.activeEngine) throw new Error('AVIATOR_ENGINE_CONFIG_INVALID_RESPONSE');
    return {
      activeEngine: row.activeEngine,
      updatedBy: row.updatedBy ?? null,
      updatedByUsername: row.updatedByUsername ?? null,
      updatedAt: new Date(row.updatedAt).toISOString(),
    };
  }

  public async fetchLatestAviatorRound(): Promise<AviatorRoundRecord | null> {
    if (!this.isReady()) return null;
    const result = await this.getPool().query(
      `SELECT * FROM aviator_rounds ORDER BY round_number DESC LIMIT 1`
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: String(row.id),
      roundNumber: Number(row.round_number),
      status: String(row.status),
      multiplier: Number(row.multiplier),
      crashMultiplier: Number(row.crash_multiplier),
      algorithmVersion: String(row.algorithm_version || 'HMAC_V1') as AviatorRoundRecord['algorithmVersion'],
      waitingEndsAtMs: row.waiting_ends_at_ms == null ? null : Number(row.waiting_ends_at_ms),
      startedAtMs: row.started_at_ms == null ? null : Number(row.started_at_ms),
      crashedAtMs: row.crashed_at_ms == null ? null : Number(row.crashed_at_ms),
      totalBetsCount: Number(row.total_bets_count || 0),
      totalBetAmount: String(row.total_bet_amount || '0'),
      tickSequence: Number(row.tick_sequence || 0),
      serverSeed: String(row.server_seed),
      serverSeedHash: String(row.server_seed_hash),
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
    };
  }

  public async persistAviatorRound(round: AviatorRoundRecord, workerId: string, fencingToken: number): Promise<void> {
    if (!this.isReady()) throw new Error('AVIATOR_DATABASE_NOT_READY');
    await this.getPool().query(
      `SELECT public.persist_aviator_round_fenced($1::jsonb,$2,$3)`,
      [JSON.stringify(round),workerId,fencingToken]
    );
  }

  public async fetchAviatorBets(roundId?: string): Promise<AviatorBet[]> {
    if (!this.isReady()) return [];
    const result = roundId
      ? await this.getPool().query(
          `SELECT * FROM aviator_bets WHERE round_id = $1 ORDER BY created_at ASC`,
          [roundId]
        )
      : await this.getPool().query(
          `SELECT * FROM aviator_bets ORDER BY created_at DESC LIMIT 1000`
        );
    return result.rows.map((row: any) => ({
      id: String(row.id),
      roundId: String(row.round_id),
      userId: String(row.user_id),
      username: String(row.username),
      betAmount: String(row.bet_amount),
      autoCashoutMultiplier: row.auto_cashout_multiplier == null ? null : Number(row.auto_cashout_multiplier),
      cashedOutMultiplier: row.cashed_out_multiplier == null ? null : Number(row.cashed_out_multiplier),
      winAmount: row.win_amount == null ? null : String(row.win_amount),
      status: String(row.status) as AviatorBet['status'],
      createdAt: new Date(row.created_at).toISOString(),
    }));
  }

  public async findAviatorBetByIdempotencyKey(key: string): Promise<AviatorBet | null> {
    if (!this.isReady() || !key) return null;
    const result = await this.getPool().query(
      `SELECT * FROM aviator_bets WHERE idempotency_key = $1 LIMIT 1`,
      [key]
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: String(row.id), roundId: String(row.round_id), userId: String(row.user_id),
      username: String(row.username), betAmount: String(row.bet_amount),
      autoCashoutMultiplier: row.auto_cashout_multiplier == null ? null : Number(row.auto_cashout_multiplier),
      cashedOutMultiplier: row.cashed_out_multiplier == null ? null : Number(row.cashed_out_multiplier),
      winAmount: row.win_amount == null ? null : String(row.win_amount),
      status: String(row.status) as AviatorBet['status'],
      createdAt: new Date(row.created_at).toISOString(),
    };
  }

  public async persistGameRound(round: DurableGameRoundRecord, workerId: string, fencingToken: number): Promise<void> {
    if (!this.isReady()) throw new Error('GAME_DATABASE_NOT_READY');
    await this.getPool().query(
      `SELECT public.persist_game_round_fenced($1::jsonb,$2,$3)`,
      [JSON.stringify(round),workerId,fencingToken]
    );
  }

  public async fetchLatestGameRound(gameId: string): Promise<DurableGameRoundRecord | null> {
    if (!this.isReady()) return null;
    const result = await this.getPool().query(
      `SELECT * FROM public.game_rounds WHERE game_id=$1 ORDER BY round_number DESC LIMIT 1`,[gameId]
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id:String(row.id),gameId:String(row.game_id),engineKey:String(row.engine_key) as DurableGameRoundRecord['engineKey'],
      roundNumber:Number(row.round_number),status:String(row.status) as DurableGameRoundRecord['status'],
      state:row.state && typeof row.state==='object' ? row.state : {},
      startsAt:row.starts_at ? new Date(row.starts_at).toISOString() : null,
      bettingClosesAt:row.betting_closes_at ? new Date(row.betting_closes_at).toISOString() : null,
      endsAt:row.ends_at ? new Date(row.ends_at).toISOString() : null,updatedAt:new Date(row.updated_at).toISOString(),
    };
  }

  public async fetchRecentRouletteHistory(limit = 30): Promise<Array<{ number: number; color: 'red' | 'black' | 'green'; timestamp: string }>> {
    if (!this.isReady()) throw new Error('GAME_DATABASE_NOT_READY');
    const safeLimit = Math.min(30, Math.max(1, Math.floor(limit)));
    const result = await this.getPool().query(
      `SELECT state->'round'->>'winningNumber' AS winning_number,
              state->'round'->>'color' AS color,
              updated_at
       FROM public.game_rounds
       WHERE game_id='game-roulette' AND status='SETTLED'
         AND state->'round'->>'winningNumber' ~ '^(0|[1-9]|[12][0-9]|3[0-6])$'
         AND state->'round'->>'color' IN ('red','black','green')
       ORDER BY round_number DESC
       LIMIT $1`,
      [safeLimit]
    );
    return result.rows.map((row: any) => ({
      number: Number(row.winning_number),
      color: String(row.color) as 'red' | 'black' | 'green',
      timestamp: new Date(row.updated_at).toISOString(),
    }));
  }

  public async fetchPlayerGameHistory(userId: string, gameId: string, gameCode: string, limit = 100): Promise<any[]> {
    if (!this.isReady()) throw new Error('GAME_DATABASE_NOT_READY');
    const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
    if (gameCode === 'aviator') {
      const result = await this.getPool().query(
        `SELECT id, round_id, round_number, bet_amount, auto_cashout_multiplier,
                cashed_out_multiplier, win_amount, status, created_at, settled_at
         FROM public.aviator_bets
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT $2`,
        [userId, safeLimit]
      );
      return result.rows.map((row: any) => ({
        id: String(row.id), roundId: String(row.round_id), roundNumber: Number(row.round_number),
        amount: String(row.bet_amount), autoCashoutMultiplier: row.auto_cashout_multiplier == null ? null : Number(row.auto_cashout_multiplier),
        cashedOutMultiplier: row.cashed_out_multiplier == null ? null : Number(row.cashed_out_multiplier),
        payout: String(row.win_amount ?? '0'), status: String(row.status),
        createdAt: new Date(row.created_at).toISOString(),
        settledAt: row.settled_at ? new Date(row.settled_at).toISOString() : null, betData: {},
      }));
    }
    const result = await this.getPool().query(
      `SELECT b.id, b.round_id, r.round_number, b.amount, b.payout, b.status,
              b.bet_data, b.created_at, b.settled_at, r.state AS round_state
       FROM public.game_bets b
       INNER JOIN public.game_rounds r ON r.id = b.round_id
       WHERE b.user_id = $1 AND b.game_id = $2
       ORDER BY b.created_at DESC
       LIMIT $3`,
      [userId, gameId, safeLimit]
    );
    return result.rows.map((row: any) => ({
      id: String(row.id), roundId: String(row.round_id), roundNumber: Number(row.round_number),
      amount: String(row.amount), payout: String(row.payout ?? '0'), status: String(row.status),
      betData: row.bet_data ?? {}, roundResult: row.round_state?.round ?? row.round_state ?? {},
      createdAt: new Date(row.created_at).toISOString(),
      settledAt: row.settled_at ? new Date(row.settled_at).toISOString() : null,
    }));
  }

  public async fetchAdminProfitLoss(adminId: string): Promise<any> {
    if (!this.isReady()) throw new Error('GAME_DATABASE_NOT_READY');
    const result = await this.getPool().query(
      'SELECT public.get_admin_profit_loss($1) AS result',
      [adminId]
    );
    return result.rows[0]?.result ?? {};
  }

  public async fetchAdminTop10Leaderboards(adminId: string): Promise<any> {
    if (!this.isReady()) throw new Error('GAME_DATABASE_NOT_READY');
    const result = await this.getPool().query(
      'SELECT public.get_admin_top10_leaderboards($1) AS result',
      [adminId]
    );
    return result.rows[0]?.result ?? {};
  }

  public async fetchAdminClientGameActivity(adminId: string, clientId: string): Promise<any> {
    if (!this.isReady()) throw new Error('GAME_DATABASE_NOT_READY');
    const result = await this.getPool().query(
      'SELECT public.get_admin_client_game_activity($1, $2) AS result',
      [adminId, clientId]
    );
    return result.rows[0]?.result ?? {};
  }

  public async fetchDurableGameBets(roundId: string): Promise<any[]> {
    if (!this.isReady()) return [];
    const result = await this.getPool().query(
      `SELECT * FROM public.game_bets WHERE round_id=$1 ORDER BY created_at ASC,id ASC`,
      [roundId]
    );
    return result.rows.map((row: any) => ({
      id: String(row.id), gameId: String(row.game_id), roundId: String(row.round_id), userId: String(row.user_id),
      sourceWalletId: String(row.source_wallet_id), escrowWalletId: String(row.escrow_wallet_id),
      amount: String(row.amount), status: String(row.status), betData: row.bet_data ?? {},
      payout: String(row.payout ?? '0'), idempotencyKey: String(row.idempotency_key),
      createdAt: new Date(row.created_at).toISOString(),
      settledAt: row.settled_at ? new Date(row.settled_at).toISOString() : null,
    }));
  }

  public async placeDurableGameBet(input: DurableGameBetInput): Promise<any> {
    if (!this.isReady()) throw new Error('GAME_DATABASE_NOT_READY');
    const result=await this.getPool().query(
      `SELECT public.place_game_bet_atomic($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11) AS result`,
      [input.id,input.gameId,input.roundId,input.userId,input.sourceWalletId,input.escrowWalletId,
       input.amount,input.idempotencyKey,JSON.stringify(input.betData),input.workerId,input.fencingToken]
    );
    return result.rows[0]?.result;
  }

  public async placeDurableGameBets(inputs: DurableGameBetInput[]): Promise<any[]> {
    if (!this.isReady()) throw new Error('GAME_DATABASE_NOT_READY');
    if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > 100) throw new Error('INVALID_GAME_BET_BATCH');
    const result=await this.getPool().query(
      `SELECT public.place_game_bets_atomic($1::jsonb) AS results`,
      [JSON.stringify(inputs.map((input)=>({
        id:input.id,gameId:input.gameId,roundId:input.roundId,userId:input.userId,
        sourceWalletId:input.sourceWalletId,escrowWalletId:input.escrowWalletId,
        amount:input.amount,idempotencyKey:input.idempotencyKey,betData:input.betData,
        workerId:input.workerId,fencingToken:input.fencingToken,
      })))]
    );
    return Array.isArray(result.rows[0]?.results) ? result.rows[0].results : [];
  }

  public async settleDurableGameBet(input: DurableGameSettlementInput): Promise<any> {
    if (!this.isReady()) throw new Error('GAME_DATABASE_NOT_READY');
    const result=await this.getPool().query(
      `SELECT public.settle_game_bet_atomic($1,$2,$3,$4,$5,$6::jsonb,$7,$8) AS result`,
      [input.id,input.betId,input.idempotencyKey,input.outcome,input.payout,JSON.stringify(input.resultData),input.workerId,input.fencingToken]
    );
    return result.rows[0]?.result;
  }

  public async acquireGameWorkerLease(key: string, workerId: string, leaseSeconds = 15): Promise<number | null> {
    if (!this.isReady()) throw new Error('GAME_DATABASE_NOT_READY');
    const result=await this.getPool().query(
      `SELECT public.acquire_game_worker_lease($1,$2,$3) AS fencing_token`,[key,workerId,leaseSeconds]
    );
    const token=result.rows[0]?.fencing_token;
    return token == null ? null : Number(token);
  }

  public async releaseGameWorkerLease(key: string, workerId: string): Promise<boolean> {
    if (!this.isReady()) return false;
    const result=await this.getPool().query(
      `SELECT public.release_game_worker_lease($1,$2) AS released`,[key,workerId]
    );
    return result.rows[0]?.released === true;
  }

  public async getTierBonusPoolSummary(): Promise<any> {
    if (!this.isReady()) throw new Error('DATABASE_NOT_READY');
    const result = await this.getPool().query('SELECT public.get_tier_bonus_pool_summary() AS result');
    return result.rows[0]?.result ?? {};
  }

  public async getPlayerTierStatus(playerId: string): Promise<any> {
    if (!this.isReady()) throw new Error('DATABASE_NOT_READY');
    const result = await this.getPool().query('SELECT public.get_player_tier_status($1) AS result',[playerId]);
    return result.rows[0]?.result ?? {};
  }

  public async allocateTierBonusPool(amount: string, idempotencyKey: string, ownerId: string): Promise<any> {
    if (!this.isReady()) throw new Error('DATABASE_NOT_READY');
    const result = await this.getPool().query(
      'SELECT public.owner_allocate_tier_bonus_pool($1::numeric,$2,$3) AS result',
      [amount,idempotencyKey,ownerId]
    );
    return result.rows[0]?.result ?? {};
  }

  public async confirmTierBonusPayout(ownerId: string): Promise<any> {
    if (!this.isReady()) throw new Error('DATABASE_NOT_READY');
    const result = await this.getPool().query('SELECT public.owner_confirm_tier_bonus_payout($1) AS result',[ownerId]);
    return result.rows[0]?.result ?? {};
  }

  public async getReferralPoolSummary(): Promise<any> {
    if (!this.isReady()) throw new Error('DATABASE_NOT_READY');
    const result = await this.getPool().query('SELECT public.get_referral_pool_summary() AS result');
    return result.rows[0]?.result ?? {};
  }

  public async allocateReferralPool(amount: string, idempotencyKey: string, ownerId: string): Promise<any> {
    if (!this.isReady()) throw new Error('DATABASE_NOT_READY');
    const result = await this.getPool().query(
      'SELECT public.owner_allocate_referral_pool($1::numeric,$2,$3) AS result',
      [amount,idempotencyKey,ownerId]
    );
    return result.rows[0]?.result ?? {};
  }

  public async confirmReferralPayout(ownerId: string): Promise<any> {
    if (!this.isReady()) throw new Error('DATABASE_NOT_READY');
    const result = await this.getPool().query('SELECT public.owner_confirm_referral_payout($1) AS result',[ownerId]);
    return result.rows[0]?.result ?? {};
  }

  public async creditReferralWelcomeBonus(requestId: string): Promise<any> {
    if (!this.isReady()) throw new Error('DATABASE_NOT_READY');
    const result = await this.getPool().query('SELECT public.credit_referral_welcome_bonus($1) AS result',[requestId]);
    return result.rows[0]?.result ?? {};
  }

  public async getReferralWelcomeBonusStatus(playerId: string): Promise<any> {
    if (!this.isReady()) throw new Error('DATABASE_NOT_READY');
    const result = await this.getPool().query('SELECT public.get_referral_welcome_bonus_status($1) AS result',[playerId]);
    return result.rows[0]?.result ?? {};
  }

  public async getPlayerReferrerBonusHistory(userId: string): Promise<Array<{ referredPlayerUserId: string; amount: string; creditedAt: string }>> {
    if (!this.isReady()) throw new Error('DATABASE_NOT_READY');
    const result = await this.getPool().query(
      `SELECT referred_player_user_id, amount, credited_at
       FROM public.referral_referrer_bonuses
       WHERE referrer_user_id = $1
       ORDER BY credited_at DESC
       LIMIT 100`,
      [userId]
    );
    return result.rows.map((row: any) => ({
      referredPlayerUserId: String(row.referred_player_user_id),
      amount: String(row.amount ?? '0'),
      creditedAt: new Date(row.credited_at).toISOString(),
    }));
  }

  public async getPlayerReferralCommissionStats(userId: string): Promise<any> {
    if (!this.isReady()) throw new Error('DATABASE_NOT_READY');
    const result = await this.getPool().query(
      'SELECT public.get_player_referral_commission_stats($1) AS result',[userId]
    );
    return result.rows[0]?.result ?? {};
  }

  public async fetchHealthFailures(limit = 100): Promise<HealthFailureRecord[] | null> {
    if (!this.isReady()) return null;
    try {
      const pool = this.getPool();
      const res = await pool.query(
        `SELECT id, occurred_at, request_id, method, path, status_code, duration_ms, component, reason_code, reason, recovery
         FROM health_failures
         ORDER BY occurred_at DESC
         LIMIT $1`,
        [Math.min(250, Math.max(1, Math.floor(limit)))]
      );
      return res.rows.map(mapHealthFailureRow);
    } catch {
      return null;
    }
  }

  public async flushAndClose(): Promise<void> {
    try {
      await this.writeQueue;
    } catch {
      // Ignore pending write error during shutdown
    }
    if (this.pool) {
      await this.pool.end().catch(() => undefined);
      this.pool = null;
      this.ready = false;
    }
  }
}

class UnifiedSupabaseStore {
  private readonly pgStore = new SupabasePostgresStore();
  private readonly httpsStore = new SupabaseHttpsStore();
  private readonly durableRoundFingerprints = new Map<string, string>();
  private readonly durableRoundWrites = new Map<string, { fingerprint: string; promise: Promise<void> }>();

  private async persistRoundOnce(key: string, fingerprint: string, write: () => Promise<void>): Promise<void> {
    const pending = this.durableRoundWrites.get(key);
    if (pending?.fingerprint === fingerprint) return pending.promise;
    if (!pending && this.durableRoundFingerprints.get(key) === fingerprint) return;

    // Serialize changed checkpoints for one round so a slower older write cannot
    // overwrite a newer phase after a network/DB scheduling race.
    const previous = pending?.promise.catch(() => undefined) ?? Promise.resolve();
    const promise = previous.then(write).then(() => {
      this.durableRoundFingerprints.set(key, fingerprint);
      if (this.durableRoundFingerprints.size > 500) {
        const oldest = this.durableRoundFingerprints.keys().next().value;
        if (oldest) this.durableRoundFingerprints.delete(oldest);
      }
    }).finally(() => {
      if (this.durableRoundWrites.get(key)?.promise === promise) this.durableRoundWrites.delete(key);
    });
    this.durableRoundWrites.set(key, { fingerprint, promise });
    return promise;
  }

  private useHttps(): boolean {
    if (String(process.env.SUPABASE_TRANSPORT || '').trim().toLowerCase() === 'postgres') {
      return false;
    }
    return this.httpsStore.isConfigured();
  }

  public isHttpsMode(): boolean {
    return this.useHttps();
  }

  public getTransportMode(): 'supabase-https' | 'supabase-postgresql' | 'in-memory' {
    if (this.useHttps()) return 'supabase-https';
    if (this.pgStore.isConfigured()) return 'supabase-postgresql';
    return 'in-memory';
  }

  public getLastError(): string | null {
    return this.useHttps() ? this.httpsStore.getLastError() : null;
  }

  public isConfigured(): boolean {
    return this.useHttps() || this.pgStore.isConfigured();
  }

  public isReady(): boolean {
    return this.useHttps() ? this.httpsStore.isReady() : this.pgStore.isReady();
  }

  public async connectAndEnsureSchema(): Promise<boolean> {
    if (this.useHttps()) {
      return this.httpsStore.connectAndVerifySchema(
        this.pgStore.isConfigured() ? () => this.pgStore.connectAndEnsureSchema() : undefined
      );
    }
    return this.pgStore.connectAndEnsureSchema();
  }

  public async checkConnection(): Promise<boolean> {
    if (this.useHttps()) {
      return this.httpsStore.checkConnection();
    }
    return this.pgStore.checkConnection();
  }

  public async fetchGlobalLeaderboardStats(): Promise<Array<{ user_id: string; username: string; created_at: string; total_winnings: string; win_count: number }>> {
    return this.useHttps()
      ? this.httpsStore.fetchGlobalLeaderboardStats()
      : this.pgStore.fetchGlobalLeaderboardStats();
  }

  public async fetchWalletById(walletId: string): Promise<Wallet | null> {
    return this.useHttps()
      ? this.httpsStore.fetchWalletById(walletId)
      : this.pgStore.fetchWalletById(walletId);
  }

  public async fetchLedgerEntries(
    walletId?: string,
    limit = 100,
    cursor?: LedgerHistoryCursor
  ): Promise<LedgerEntry[]> {
    return this.useHttps()
      ? this.httpsStore.fetchLedgerEntries(walletId, limit, cursor)
      : this.pgStore.fetchLedgerEntries(walletId, limit, cursor);
  }

  public async fetchAuthorizedTokenRequests(userId: string, role: string): Promise<TokenRequest[]> {
    return this.useHttps()
      ? this.httpsStore.fetchAuthorizedTokenRequests(userId, role)
      : this.pgStore.fetchAuthorizedTokenRequests(userId, role);
  }

  public async loadSnapshot(options: { includeFinancialHistory?: boolean } = {}): Promise<StorageSnapshot | null> {
    if (this.useHttps()) {
      return this.httpsStore.loadSnapshot(options);
    }
    return this.pgStore.loadSnapshot(options);
  }

  public async seedInitialState(snapshot: StorageSnapshot): Promise<void> {
    if (this.useHttps()) {
      return this.httpsStore.seedInitialState(snapshot);
    }
    return this.pgStore.seedInitialState(snapshot);
  }

  public async executeAtomicTransfer(params: AtomicWalletTransferInput): Promise<AtomicWalletTransferResult> {
    if (this.useHttps()) return this.httpsStore.executeAtomicTransfer(params);
    return this.pgStore.executeAtomicTransfer(params);
  }

  public async assertAviatorSchemaVersion(): Promise<void> {
    if (this.useHttps()) return this.httpsStore.assertAviatorSchemaVersion();
    return this.pgStore.assertAviatorSchemaVersion();
  }

  public async getAviatorEngineConfig(): Promise<AviatorEngineConfig> {
    return this.useHttps() ? this.httpsStore.getAviatorEngineConfig() : this.pgStore.getAviatorEngineConfig();
  }

  public async setAviatorEngineConfig(activeEngine: AviatorEngineConfig['activeEngine'], actorId: string, actorUsername: string): Promise<AviatorEngineConfig> {
    return this.useHttps()
      ? this.httpsStore.setAviatorEngineConfig(activeEngine, actorId, actorUsername)
      : this.pgStore.setAviatorEngineConfig(activeEngine, actorId, actorUsername);
  }

  public async fetchLatestAviatorRound(): Promise<AviatorRoundRecord | null> {
    return this.useHttps() ? this.httpsStore.fetchLatestAviatorRound() : this.pgStore.fetchLatestAviatorRound();
  }

  public async persistAviatorRound(round: AviatorRoundRecord, workerId: string, fencingToken: number): Promise<void> {
    const key = `aviator:${round.id}:${workerId}:${fencingToken}`;
    const fingerprint = JSON.stringify({ ...round, createdAt: undefined, updatedAt: undefined });
    return this.persistRoundOnce(key, fingerprint, () => this.useHttps()
      ? this.httpsStore.persistAviatorRound(round,workerId,fencingToken)
      : this.pgStore.persistAviatorRound(round,workerId,fencingToken));
  }

  public async fetchAviatorBets(roundId?: string): Promise<AviatorBet[]> {
    return this.useHttps() ? this.httpsStore.fetchAviatorBets(roundId) : this.pgStore.fetchAviatorBets(roundId);
  }

  public async findAviatorBetByIdempotencyKey(key: string): Promise<AviatorBet | null> {
    return this.useHttps()
      ? this.httpsStore.findAviatorBetByIdempotencyKey(key)
      : this.pgStore.findAviatorBetByIdempotencyKey(key);
  }

  public persistTransfer(params: {
    transaction: WalletTransaction;
    sourceWallet?: Wallet;
    targetWallet: Wallet;
    debitEntry?: LedgerEntry;
    creditEntry: LedgerEntry;
    updatedGames: GameInfo[];
  }) {
    if (this.useHttps()) {
      return this.httpsStore.persistTransfer(params);
    }
    return this.pgStore.persistTransfer(params);
  }

  public persistUserCreated(params: {
    user: StoredUserRecord;
    wallet?: Wallet;
    referral?: ReferralCodeRecord;
  }) {
    if (this.useHttps()) {
      return this.httpsStore.persistUserCreated(params);
    }
    return this.pgStore.persistUserCreated(params);
  }

  public async fetchUserPaymentQr(userId: string): Promise<string | null> {
    return this.useHttps() ? this.httpsStore.fetchUserPaymentQr(userId) : this.pgStore.fetchUserPaymentQr(userId);
  }

  public async persistUserPassword(userId: string, passwordHash: string, updatedAt: string): Promise<void> {
    if (this.useHttps()) return this.httpsStore.persistUserPassword(userId, passwordHash, updatedAt);
    return this.pgStore.persistUserPassword(userId, passwordHash, updatedAt);
  }

  public async persistUserStatus(userId: string, isActive: boolean, updatedAt: string): Promise<void> {
    if (this.useHttps()) return this.httpsStore.persistUserStatus(userId, isActive, updatedAt);
    return this.pgStore.persistUserStatus(userId, isActive, updatedAt);
  }

  public persistUserPaymentDetails(user: StoredUserRecord) {
    if (this.useHttps()) {
      return this.httpsStore.persistUserPaymentDetails(user);
    }
    return this.pgStore.persistUserPaymentDetails(user);
  }

  public persistTokenRequest(request: TokenRequest) {
    if (this.useHttps()) {
      return this.httpsStore.persistTokenRequest(request);
    }
    return this.pgStore.persistTokenRequest(request);
  }

  public async persistTokenRequestAndWait(request: TokenRequest): Promise<void> {
    if (this.useHttps()) {
      return this.httpsStore.persistTokenRequestAndWait(request);
    }
    return this.pgStore.persistTokenRequestAndWait(request);
  }

  public persistWithdrawalRequest(request: WithdrawalRequest) {
    if (this.useHttps()) {
      return this.httpsStore.persistWithdrawalRequest(request);
    }
    return this.pgStore.persistWithdrawalRequest(request);
  }

  public persistAuditLog(log: AuditLog) {
    if (this.useHttps()) {
      return this.httpsStore.persistAuditLog(log);
    }
    return this.pgStore.persistAuditLog(log);
  }

  public persistHealthFailure(event: HealthFailureRecord) {
    if (this.useHttps()) {
      return this.httpsStore.persistHealthFailure(event);
    }
    return this.pgStore.persistHealthFailure(event);
  }

  public async persistGameRound(round: DurableGameRoundRecord, workerId: string, fencingToken: number): Promise<void> {
    const durableState = { ...round };
    delete durableState.updatedAt;
    const key = `game:${round.id}:${workerId}:${fencingToken}`;
    return this.persistRoundOnce(key, JSON.stringify(durableState), () => this.useHttps()
      ? this.httpsStore.persistGameRound(round,workerId,fencingToken)
      : this.pgStore.persistGameRound(round,workerId,fencingToken));
  }
  public async fetchRecentRouletteHistory(limit = 30): Promise<Array<{ number: number; color: 'red' | 'black' | 'green'; timestamp: string }>> {
    return this.useHttps()
      ? this.httpsStore.fetchRecentRouletteHistory(limit)
      : this.pgStore.fetchRecentRouletteHistory(limit);
  }
  public async fetchLatestGameRound(gameId: string): Promise<DurableGameRoundRecord | null> {
    return this.useHttps() ? this.httpsStore.fetchLatestGameRound(gameId) : this.pgStore.fetchLatestGameRound(gameId);
  }
  public async fetchPlayerGameHistory(userId: string, gameId: string, gameCode: string, limit = 100): Promise<any[]> {
    return this.useHttps()
      ? this.httpsStore.fetchPlayerGameHistory(userId, gameId, gameCode, limit)
      : this.pgStore.fetchPlayerGameHistory(userId, gameId, gameCode, limit);
  }
  public async fetchAdminProfitLoss(adminId: string): Promise<any> {
    return this.useHttps()
      ? this.httpsStore.fetchAdminProfitLoss(adminId)
      : this.pgStore.fetchAdminProfitLoss(adminId);
  }

  public async fetchAdminTop10Leaderboards(adminId: string): Promise<any> {
    return this.useHttps()
      ? this.httpsStore.fetchAdminTop10Leaderboards(adminId)
      : this.pgStore.fetchAdminTop10Leaderboards(adminId);
  }

  public async fetchAdminClientGameActivity(adminId: string, clientId: string): Promise<any> {
    return this.useHttps()
      ? this.httpsStore.fetchAdminClientGameActivity(adminId, clientId)
      : this.pgStore.fetchAdminClientGameActivity(adminId, clientId);
  }

  public async fetchDurableGameBets(roundId: string): Promise<any[]> {
    return this.useHttps() ? this.httpsStore.fetchDurableGameBets(roundId) : this.pgStore.fetchDurableGameBets(roundId);
  }
  public async placeDurableGameBet(input: DurableGameBetInput): Promise<any> {
    return this.useHttps() ? this.httpsStore.placeDurableGameBet(input) : this.pgStore.placeDurableGameBet(input);
  }
  public async placeDurableGameBets(inputs: DurableGameBetInput[]): Promise<any[]> {
    return this.useHttps() ? this.httpsStore.placeDurableGameBets(inputs) : this.pgStore.placeDurableGameBets(inputs);
  }
  public async settleDurableGameBet(input: DurableGameSettlementInput): Promise<any> {
    return this.useHttps() ? this.httpsStore.settleDurableGameBet(input) : this.pgStore.settleDurableGameBet(input);
  }
  public async acquireGameWorkerLease(key: string, workerId: string, leaseSeconds = 15): Promise<number | null> {
    return this.useHttps() ? this.httpsStore.acquireGameWorkerLease(key, workerId, leaseSeconds) : this.pgStore.acquireGameWorkerLease(key, workerId, leaseSeconds);
  }
  public async releaseGameWorkerLease(key: string, workerId: string): Promise<boolean> {
    return this.useHttps() ? this.httpsStore.releaseGameWorkerLease(key, workerId) : this.pgStore.releaseGameWorkerLease(key, workerId);
  }

  public async getTierBonusPoolSummary(): Promise<any> {
    return this.useHttps() ? this.httpsStore.getTierBonusPoolSummary() : this.pgStore.getTierBonusPoolSummary();
  }
  public async getPlayerTierStatus(playerId: string): Promise<any> {
    return this.useHttps() ? this.httpsStore.getPlayerTierStatus(playerId) : this.pgStore.getPlayerTierStatus(playerId);
  }
  public async allocateTierBonusPool(amount: string, idempotencyKey: string, ownerId: string): Promise<any> {
    return this.useHttps()
      ? this.httpsStore.allocateTierBonusPool(amount,idempotencyKey,ownerId)
      : this.pgStore.allocateTierBonusPool(amount,idempotencyKey,ownerId);
  }
  public async confirmTierBonusPayout(ownerId: string): Promise<any> {
    return this.useHttps() ? this.httpsStore.confirmTierBonusPayout(ownerId) : this.pgStore.confirmTierBonusPayout(ownerId);
  }

  public async getReferralPoolSummary(): Promise<any> {
    return this.useHttps() ? this.httpsStore.getReferralPoolSummary() : this.pgStore.getReferralPoolSummary();
  }
  public async allocateReferralPool(amount: string, idempotencyKey: string, ownerId: string): Promise<any> {
    return this.useHttps()
      ? this.httpsStore.allocateReferralPool(amount,idempotencyKey,ownerId)
      : this.pgStore.allocateReferralPool(amount,idempotencyKey,ownerId);
  }
  public async confirmReferralPayout(ownerId: string): Promise<any> {
    return this.useHttps() ? this.httpsStore.confirmReferralPayout(ownerId) : this.pgStore.confirmReferralPayout(ownerId);
  }

  public async creditReferralWelcomeBonus(requestId: string): Promise<any> {
    return this.useHttps() ? this.httpsStore.creditReferralWelcomeBonus(requestId) : this.pgStore.creditReferralWelcomeBonus(requestId);
  }
  public async getReferralWelcomeBonusStatus(playerId: string): Promise<any> {
    return this.useHttps() ? this.httpsStore.getReferralWelcomeBonusStatus(playerId) : this.pgStore.getReferralWelcomeBonusStatus(playerId);
  }
  public async getPlayerReferrerBonusHistory(userId: string): Promise<Array<{ referredPlayerUserId: string; amount: string; creditedAt: string }>> {
    return this.useHttps()
      ? this.httpsStore.getPlayerReferrerBonusHistory(userId)
      : this.pgStore.getPlayerReferrerBonusHistory(userId);
  }

  public async getPlayerReferralCommissionStats(userId: string): Promise<any> {
    return this.useHttps()
      ? this.httpsStore.getPlayerReferralCommissionStats(userId)
      : this.pgStore.getPlayerReferralCommissionStats(userId);
  }

  public async fetchHealthFailures(limit = 100): Promise<HealthFailureRecord[] | null> {
    if (this.useHttps()) {
      return this.httpsStore.fetchHealthFailures(limit);
    }
    return this.pgStore.fetchHealthFailures(limit);
  }

  public async flushAndClose(): Promise<void> {
    await Promise.all([this.httpsStore.flushAndClose(), this.pgStore.flushAndClose()]);
  }
}

export const postgresStore = new UnifiedSupabaseStore();
