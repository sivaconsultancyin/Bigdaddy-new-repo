import { Pool, PoolClient } from 'pg';
import {
  AuditLog,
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

function shouldUseSsl(connectionString: string): boolean | { rejectUnauthorized: false } {
  if (process.env.PGSSLMODE === 'disable') return false;
  if (
    connectionString.includes('localhost') ||
    connectionString.includes('127.0.0.1') ||
    connectionString.includes('sslmode=disable')
  ) {
    return false;
  }
  return { rejectUnauthorized: false };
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
  `CREATE TABLE IF NOT EXISTS wallets (
    id TEXT PRIMARY KEY,
    user_id TEXT UNIQUE,
    wallet_type TEXT NOT NULL,
    game_id TEXT,
    balance NUMERIC(30, 0) NOT NULL DEFAULT 0,
    reserved_balance NUMERIC(30, 0) NOT NULL DEFAULT 0,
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
    amount NUMERIC(30, 0) NOT NULL,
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
  `CREATE TABLE IF NOT EXISTS ledger_entries (
    id TEXT PRIMARY KEY,
    transaction_id TEXT NOT NULL,
    wallet_id TEXT NOT NULL,
    direction TEXT NOT NULL,
    amount NUMERIC(30, 0) NOT NULL,
    balance_after NUMERIC(30, 0) NOT NULL,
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
    amount NUMERIC(30, 0) NOT NULL,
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
    pool_balance NUMERIC(30, 0) NOT NULL DEFAULT 0,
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

  public async loadSnapshot(): Promise<StorageSnapshot | null> {
    if (!this.isReady()) return null;
    const pool = this.getPool();

    const usersRes = await pool.query(
      `SELECT id, username, email, password_hash, role, parent_id, referred_by, referral_code,
              upi_id, upi_qr_code, payment_account_name, created_at, updated_at
       FROM users`
    );
    const walletsRes = await pool.query(
      `SELECT id, user_id, wallet_type, game_id, balance, reserved_balance, created_at, updated_at
       FROM wallets`
    );

    if (usersRes.rows.length === 0 || walletsRes.rows.length === 0) {
      return null;
    }

    const [
      txRes,
      ledgerRes,
      tokenReqRes,
      wdReqRes,
      referralRes,
      gamesRes,
      auditRes,
    ] = await Promise.all([
      pool.query(
        `SELECT id, idempotency_key, type, amount, source_wallet_id, target_wallet_id, status, metadata, created_at
         FROM wallet_transactions
         ORDER BY created_at ASC`
      ),
      pool.query(
        `SELECT id, transaction_id, wallet_id, direction, amount, balance_after, description, timestamp
         FROM ledger_entries
         ORDER BY timestamp ASC`
      ),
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
      tokenRequests: tokenReqRes.rows.map(mapTokenRequestRow),
      withdrawalRequests: wdReqRes.rows.map(mapWithdrawalRequestRow),
      referralCodes: referralRes.rows.map(mapReferralCodeRow),
      games: gamesRes.rows.map(mapGameRow),
      auditLogs: auditRes.rows.map(mapAuditLogRow),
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
    wallet: Wallet;
    referral?: ReferralCodeRecord;
  }) {
    const snapshot = {
      user: { ...params.user },
      wallet: { ...params.wallet },
      referral: params.referral ? { ...params.referral } : undefined,
    };

    this.enqueue('user-created', async () => {
      await this.withTransaction(async (client) => {
        await this.upsertUser(client, snapshot.user);
        await this.upsertWallet(client, snapshot.wallet);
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

  public persistUserPaymentDetails(user: StoredUserRecord) {
    const snapshot = { ...user };
    this.enqueue('user-payment-details', async () => {
      const pool = this.getPool();
      await pool.query(
        `UPDATE users
         SET upi_id = $1, upi_qr_code = $2, payment_account_name = $3, updated_at = $4
         WHERE id = $5`,
        [
          snapshot.upiId ?? null,
          snapshot.upiQrCode ?? null,
          snapshot.paymentAccountName ?? null,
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

  public async loadSnapshot(): Promise<StorageSnapshot | null> {
    if (this.useHttps()) {
      return this.httpsStore.loadSnapshot();
    }
    return this.pgStore.loadSnapshot();
  }

  public async seedInitialState(snapshot: StorageSnapshot): Promise<void> {
    if (this.useHttps()) {
      return this.httpsStore.seedInitialState(snapshot);
    }
    return this.pgStore.seedInitialState(snapshot);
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
    wallet: Wallet;
    referral?: ReferralCodeRecord;
  }) {
    if (this.useHttps()) {
      return this.httpsStore.persistUserCreated(params);
    }
    return this.pgStore.persistUserCreated(params);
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
