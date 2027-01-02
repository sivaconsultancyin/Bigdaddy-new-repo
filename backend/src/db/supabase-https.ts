import { createHash } from 'node:crypto';
import { SYSTEM_WALLETS } from '../../../shared/src/constants';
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
  toAuditLogDbRow,
  toGameDbRow,
  toHealthFailureDbRow,
  toLedgerDbRow,
  toReferralCodeDbRow,
  toTokenRequestDbRow,
  toTransactionDbRow,
  toUserDbRow,
  toWalletDbRow,
  toWithdrawalRequestDbRow,
} from './mappers';
import type {
  HealthFailureRecord,
  ReferralCodeRecord,
  StorageSnapshot,
  StoredUserRecord,
  LedgerHistoryCursor,
  AviatorRoundRecord,
  AviatorEngineConfig,
  DurableGameRoundRecord,
  DurableGameBetInput,
  DurableGameSettlementInput,
} from './postgres';

type SupabaseHttpMetric = {
  requestCount: number;
  requestBytes: number;
  responseBytes: number;
  totalDurationMs: number;
  maxDurationMs: number;
};

const supabaseHttpMetrics = new Map<string, SupabaseHttpMetric>();

function flushSupabaseHttpMetrics(): void {
  if (supabaseHttpMetrics.size === 0) return;
  const endpoints = Array.from(supabaseHttpMetrics.entries()).map(([key, metric]) => {
    const [method, endpoint, statusCode, source] = key.split(' ');
    return {
      method,
      endpoint,
      statusCode: Number(statusCode),
      source,
      requestCount: metric.requestCount,
      requestBytes: metric.requestBytes,
      responseBytes: metric.responseBytes,
      averageDurationMs: Math.round(metric.totalDurationMs / metric.requestCount),
      maxDurationMs: metric.maxDurationMs,
    };
  });
  console.log('[supabase-http-summary]', JSON.stringify({
    windowSeconds: 60,
    endpointCount: endpoints.length,
    endpoints,
    timestamp: new Date().toISOString(),
  }));
  supabaseHttpMetrics.clear();
}

const supabaseMetricsTimer = setInterval(flushSupabaseHttpMetrics, 60_000);
supabaseMetricsTimer.unref?.();

function recordSupabaseHttpMetric(
  method: string,
  pathWithQuery: string,
  statusCode: number,
  requestBytes: number,
  responseBytes: number,
  durationMs: number,
  source: string
): void {
  // Never retain query strings: they can contain user IDs or other identifiers.
  const endpoint = pathWithQuery.split('?')[0].replace(/^\/+/, '');
  const safeSource = source.replace(/[^a-zA-Z0-9:_-]/g, '_').slice(0, 100) || 'direct';
  const key = `${method} ${endpoint} ${statusCode} ${safeSource}`;
  const metric = supabaseHttpMetrics.get(key) ?? {
    requestCount: 0,
    requestBytes: 0,
    responseBytes: 0,
    totalDurationMs: 0,
    maxDurationMs: 0,
  };
  metric.requestCount += 1;
  metric.requestBytes += requestBytes;
  metric.responseBytes += responseBytes;
  metric.totalDurationMs += durationMs;
  metric.maxDurationMs = Math.max(metric.maxDurationMs, durationMs);
  supabaseHttpMetrics.set(key, metric);
}

export interface SupabaseHttpsCredentials {
  url: string;
  apiKey: string;
}

export function parseSupabaseHttpsConfig():
  | { configured: false }
  | { configured: true; valid: true; credentials: SupabaseHttpsCredentials }
  | { configured: true; valid: false; error: string } {
  const rawUrl = String(process.env.SUPABASE_URL || process.env.SUPABASE_HTTPS_URL || '').trim();
  // This adapter performs privileged reads and writes. Never accept a publishable/anon
  // key here: it is not a server credential and must not be used to bypass RLS.
  const apiKey = String(
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.SUPABASE_SECRET_KEY ||
      ''
  ).trim();

  if (!rawUrl && !apiKey) {
    return { configured: false };
  }
  if (!rawUrl) {
    return {
      configured: true,
      valid: false,
      error: 'SUPABASE_URL is missing. Set SUPABASE_URL=https://<project-ref>.supabase.co',
    };
  }
  if (!apiKey) {
    return {
      configured: true,
      valid: false,
      error: 'SUPABASE_SERVICE_ROLE_KEY (or server-only SUPABASE_SECRET_KEY) is missing for Supabase HTTPS access',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      configured: true,
      valid: false,
      error: 'SUPABASE_URL is invalid. Expected https://<project-ref>.supabase.co',
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      configured: true,
      valid: false,
      error: 'SUPABASE_URL must use HTTPS (https://...)',
    };
  }
  if (parsed.username || parsed.password) {
    return {
      configured: true,
      valid: false,
      error: 'SUPABASE_URL must not contain embedded credentials',
    };
  }

  const normalizedUrl = `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  return {
    configured: true,
    valid: true,
    credentials: { url: normalizedUrl, apiKey },
  };
}

class SupabaseHttpsApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string | null,
    message: string
  ) {
    super(message);
    this.name = 'SupabaseHttpsApiError';
  }
}

export class SupabaseHttpsStore {
  private ready = false;
  private lastError: string | null = null;
  private aviatorEngineConfigCache: { value: AviatorEngineConfig; expiresAt: number } | null = null;
  private aviatorEngineConfigRequest: Promise<AviatorEngineConfig> | null = null;
  private aviatorEngineConfigGeneration = 0;
  private static readonly AVIATOR_ENGINE_CONFIG_CACHE_TTL_MS = 5 * 60_000;
  private writeQueue: Promise<void> = Promise.resolve();
  private connectionCheckAt = 0;
  private connectionCheckResult = false;
  private connectionCheckInFlight: Promise<boolean> | null = null;
  private readonly durableRoundFingerprints = new Map<string, string>();
  // Share concurrent reads without caching balances across requests.
  private readonly walletFetchesInFlight = new Map<string, Promise<Wallet | null>>();
  private readonly walletReadCache = new Map<string, { value: Wallet | null; expiresAt: number }>();
  private walletReadGeneration = 0;
  private static readonly WALLET_READ_CACHE_TTL_MS = 1_000;
  // Pool balances are display-only in game state responses. Keep them briefly cached
  // to avoid a Supabase GET on every game-state poll; player/treasury balances retain
  // the existing 1-second freshness window.
  private static readonly POOL_WALLET_IDS = new Set<string>([
    SYSTEM_WALLETS.AVIATOR_POOL,
    SYSTEM_WALLETS.ROULETTE_POOL,
    SYSTEM_WALLETS.DICE_POOL,
    SYSTEM_WALLETS.DRAGON_TIGER_POOL,
    SYSTEM_WALLETS.ANDAR_BAHAR_POOL,
  ]);
  private static readonly POOL_WALLET_READ_CACHE_TTL_MS = 15_000;

  private invalidateWalletReadCache(walletIds?: string[]): void {
    this.walletReadGeneration += 1;
    if (!walletIds?.length) {
      this.walletReadCache.clear();
      this.walletFetchesInFlight.clear();
      return;
    }
    for (const walletId of walletIds) {
      this.walletReadCache.delete(walletId);
      this.walletFetchesInFlight.delete(walletId);
    }
  }

  public isConfigured(): boolean {
    return parseSupabaseHttpsConfig().configured;
  }

  public isReady(): boolean {
    return this.ready;
  }

  public getLastError(): string | null {
    return this.lastError;
  }

  private getCredentials(): SupabaseHttpsCredentials {
    const parsed = parseSupabaseHttpsConfig();
    if (!parsed.configured) {
      throw new Error('Supabase HTTPS credentials are not configured');
    }
    if (!parsed.valid) {
      throw new Error(parsed.error);
    }
    return parsed.credentials;
  }

  private async request<T = any>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    pathWithQuery: string,
    options?: {
      body?: unknown;
      prefer?: string;
      headers?: Record<string, string>;
      metricSource?: string;
    }
  ): Promise<T> {
    const creds = this.getCredentials();
    const targetUrl = `${creds.url}/rest/v1/${pathWithQuery.replace(/^\/+/, '')}`;
    const headers: Record<string, string> = {
      apikey: creds.apiKey,
      Authorization: `Bearer ${creds.apiKey}`,
      Accept: 'application/json',
      ...(options?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(options?.prefer ? { Prefer: options.prefer } : {}),
      ...(options?.headers || {}),
    };

    const requestBody = options?.body !== undefined ? JSON.stringify(options.body) : undefined;
    const requestBytes = requestBody === undefined ? 0 : Buffer.byteLength(requestBody, 'utf8');
    const startedAt = Date.now();
    let statusCode = 0;
    let responseBytes = 0;

    try {
      const res = await fetch(targetUrl, {
        method,
        headers,
        body: requestBody,
        signal: AbortSignal.timeout(12000),
      });
      statusCode = res.status;

      const rawText = await res.text();
      responseBytes = Buffer.byteLength(rawText, 'utf8');
      let parsed: any = null;
      if (rawText) {
        try {
          parsed = JSON.parse(rawText);
        } catch {
          parsed = null;
        }
      }

      if (!res.ok) {
        const code = parsed?.code ? String(parsed.code) : null;
        const msg = parsed?.message || parsed?.hint || rawText || `Supabase HTTPS error (${res.status})`;
        throw new SupabaseHttpsApiError(res.status, code, msg);
      }

      return parsed as T;
    } finally {
      recordSupabaseHttpMetric(
        method,
        pathWithQuery,
        statusCode,
        requestBytes,
        responseBytes,
        Date.now() - startedAt,
        options?.metricSource || 'direct'
      );
    }
  }

  private async selectAll<T = any>(table: string, queryParams: string, metricSource = `selectAll:${table}`): Promise<T[]> {
    const pageSize = 1000;
    const allRows: T[] = [];
    for (let page = 0; page < 50; page++) {
      const start = page * pageSize;
      const end = start + pageSize - 1;
      const rows = await this.request<T[]>('GET', `${table}?${queryParams}`, {
        headers: {
          'Range-Unit': 'items',
          Range: `${start}-${end}`,
        },
        metricSource: `${metricSource}:range-${start}-${end}`,
      });
      if (!Array.isArray(rows) || rows.length === 0) break;
      allRows.push(...rows);
      if (rows.length < pageSize) break;
    }
    return allRows;
  }

  private async upsertChunked(
    table: string,
    rows: Record<string, any>[],
    onConflict: string,
    resolution: 'merge-duplicates' | 'ignore-duplicates'
  ): Promise<void> {
    if (rows.length === 0) return;
    const chunkSize = 200;
    for (let i = 0; i < rows.length; i += chunkSize) {
      const chunk = rows.slice(i, i + chunkSize);
      await this.request('POST', `${table}?on_conflict=${encodeURIComponent(onConflict)}`, {
        body: chunk,
        prefer: `resolution=${resolution},return=minimal`,
      });
    }
  }

  public async connectAndVerifySchema(ensureSchemaViaPg?: () => Promise<boolean>): Promise<boolean> {
    const parsed = parseSupabaseHttpsConfig();
    if (!parsed.configured) {
      this.ready = false;
      this.lastError = null;
      return false;
    }
    if (!parsed.valid) {
      this.ready = false;
      this.lastError = parsed.error;
      console.error(`❌ Supabase HTTPS configuration error: ${parsed.error}`);
      return false;
    }

    try {
      await this.request('GET', 'users?select=id&limit=1');
      this.ready = true;
      this.lastError = null;
      return true;
    } catch (err) {
      const isMissingTable =
        err instanceof SupabaseHttpsApiError &&
        (err.status === 404 || err.code === 'PGRST205' || err.code === '42P01');

      if (isMissingTable && ensureSchemaViaPg) {
        try {
          const bootstrapped = await ensureSchemaViaPg();
          if (bootstrapped) {
            await this.request('GET', 'users?select=id&limit=1');
            this.ready = true;
            this.lastError = null;
            return true;
          }
        } catch {
          // Fall through to report schema not initialized
        }
      }

      this.ready = false;
      this.lastError = isMissingTable
        ? 'SUPABASE_SCHEMA_NOT_INITIALIZED'
        : err instanceof Error
        ? err.message
        : String(err);

      if (isMissingTable) {
        console.error(
          '⚠️ Supabase HTTPS connected, but tables do not exist yet. Run /supabase/schema.sql in Supabase SQL Editor.'
        );
      } else {
        console.error(`⚠️ Supabase HTTPS verification failed: ${this.lastError}`);
      }
      return false;
    }
  }

  public async checkConnection(): Promise<boolean> {
    if (!this.isConfigured()) return false;

    // Health probes can arrive more frequently than the database needs to be queried.
    // Coalesce concurrent probes and briefly reuse the last result; failed checks have
    // a shorter cache so database recovery is detected quickly.
    const now = Date.now();
    // Readiness probes are frequent on hosted instances. Reuse a successful
    // probe for at most one minute; failed probes still retry quickly so recovery
    // is detected without delaying financial writes (which always use live RPCs).
    // This is a connectivity probe against the users table, not a per-request
    // authentication lookup. Successful probes can safely be reused for 5 min;
    // failed probes retry quickly so database recovery is detected promptly.
    const cacheTtlMs = this.connectionCheckResult ? 5 * 60_000 : 5_000;
    if (now - this.connectionCheckAt < cacheTtlMs) {
      return this.connectionCheckResult;
    }
    if (this.connectionCheckInFlight) return this.connectionCheckInFlight;

    this.connectionCheckInFlight = (async () => {
      try {
        await this.request('GET', 'users?select=id&limit=1');
        this.ready = true;
        this.lastError = null;
        this.connectionCheckResult = true;
      } catch (err) {
        this.ready = false;
        this.lastError = err instanceof Error ? err.message : String(err);
        this.connectionCheckResult = false;
      } finally {
        this.connectionCheckAt = Date.now();
        this.connectionCheckInFlight = null;
      }
      return this.connectionCheckResult;
    })();

    return this.connectionCheckInFlight;
  }

  public async fetchGlobalLeaderboardStats(): Promise<Array<{ user_id: string; username: string; created_at: string; total_winnings: string; win_count: number }>> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    const result = await this.request<any>('POST', 'rpc/get_global_player_leaderboard', { body: {} });
    return Array.isArray(result) ? result : [];
  }

  public async fetchWalletById(walletId: string): Promise<Wallet | null> {
    if (!this.isReady()) return null;

    // Reuse a very recent balance for UI reads. The 1-second TTL bounds staleness
    // across multiple backend instances; local wallet mutations invalidate it.
    const cached = this.walletReadCache.get(walletId);
    if (cached && cached.expiresAt > Date.now()) return cached.value ? { ...cached.value } : null;
    if (cached) this.walletReadCache.delete(walletId);
    const existing = this.walletFetchesInFlight.get(walletId);
    if (existing) return existing;

    const readGeneration = this.walletReadGeneration;
    const fetchPromise = this.request<any[]>(
      'GET',
      `wallets?select=id,user_id,wallet_type,game_id,balance,reserved_balance,created_at,updated_at&id=eq.${encodeURIComponent(walletId)}&limit=1`,
      { metricSource: 'wallet-by-id' }
    )
      .then((rows) => {
        const wallet = Array.isArray(rows) && rows[0] ? mapWalletRow(rows[0]) : null;
        // Do not repopulate a stale cache if a bet/settlement committed while
        // this GET was still in flight.
        if (readGeneration === this.walletReadGeneration) {
          this.walletReadCache.set(walletId, { value: wallet, expiresAt: Date.now() + (SupabaseHttpsStore.POOL_WALLET_IDS.has(walletId) ? SupabaseHttpsStore.POOL_WALLET_READ_CACHE_TTL_MS : SupabaseHttpsStore.WALLET_READ_CACHE_TTL_MS) });
        }
        return wallet ? { ...wallet } : null;
      })
      .finally(() => {
        if (this.walletFetchesInFlight.get(walletId) === fetchPromise) {
          this.walletFetchesInFlight.delete(walletId);
        }
      });

    this.walletFetchesInFlight.set(walletId, fetchPromise);
    return fetchPromise;
  }

  public async fetchLedgerEntries(
    walletId?: string,
    limit = 100,
    cursor?: LedgerHistoryCursor
  ): Promise<LedgerEntry[]> {
    if (!this.isReady()) throw new Error('LEDGER_DATABASE_NOT_READY');
    const safeLimit = Math.min(100, Math.max(1, Math.trunc(limit) || 1));
    const walletFilter = walletId ? `&wallet_id=eq.${encodeURIComponent(walletId)}` : '';
    const cursorFilter = cursor
      ? `&or=${encodeURIComponent(`(timestamp.lt.${cursor.timestamp},and(timestamp.eq.${cursor.timestamp},id.lt.${cursor.id}))`)}`
      : '';
    const rows = await this.request<any[]>(
      'GET',
      `ledger_entries?select=*&order=timestamp.desc,id.desc${walletFilter}${cursorFilter}&limit=${safeLimit}`
    );
    return Array.isArray(rows) ? rows.map(mapLedgerRow) : [];
  }

  public async fetchAuthorizedTokenRequests(userId: string, role: string): Promise<TokenRequest[]> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    const filter = role === 'OWNER'
      ? ''
      : role === 'PLAYER'
        ? `&requester_id=eq.${encodeURIComponent(userId)}`
        : `&or=${encodeURIComponent(`(approver_id.eq.${userId},requester_id.eq.${userId})`)}`;
    const rows = await this.selectAll<any>(
      'token_requests',
      `select=*&order=created_at.desc,id.desc${filter}`,
      'authorized-token-requests'
    );
    return rows.map(mapTokenRequestRow);
  }

  public async loadSnapshot(options: { includeFinancialHistory?: boolean } = {}): Promise<StorageSnapshot | null> {
    if (!this.isReady()) return null;

    const [usersRows, walletsRows] = await Promise.all([
      this.selectAll('users', 'select=id,username,email,password_hash,role,parent_id,referred_by,referral_code,upi_id,payment_account_name,is_active,created_at,updated_at&order=id.asc'),
      this.selectAll('wallets', 'select=id,user_id,wallet_type,game_id,balance,reserved_balance,created_at,updated_at&order=id.asc'),
    ]);

    const includeFinancialHistory = options.includeFinancialHistory !== false;
    const [historyRows, tokenExistsRows, wdReqRows, referralRows, gameRows, auditRows] =
      await Promise.all([
        includeFinancialHistory
          ? Promise.all([
              this.selectAll('wallet_transactions', 'select=*&order=created_at.asc,id.asc'),
              this.selectAll('ledger_entries', 'select=*&order=timestamp.asc,id.asc'),
            ])
          : Promise.all([
              this.request<any[]>('GET', 'wallet_transactions?select=id&limit=1', { metricSource: 'snapshot:financial-history-exists:wallet_transactions' }),
              this.request<any[]>('GET', 'ledger_entries?select=id&limit=1', { metricSource: 'snapshot:financial-history-exists:ledger_entries' }),
            ]),
        this.request<any[]>('GET', 'token_requests?select=id&limit=1', { metricSource: 'snapshot:token-requests-exists' }),
        this.selectAll('withdrawal_requests', 'select=*&order=created_at.asc,id.asc'),
        this.selectAll('referral_codes', 'select=*&order=code.asc'),
        this.selectAll('games', 'select=*&order=id.asc'),
        this.request<any[]>('GET', 'audit_logs?select=*&order=timestamp.desc,id.desc&limit=100', { metricSource: 'snapshot:audit_logs:latest-500' }),
      ]);

    const txRows = includeFinancialHistory ? historyRows[0] : [];
    const ledgerRows = includeFinancialHistory ? historyRows[1] : [];
    const hasFinancialHistory = includeFinancialHistory
      ? txRows.length > 0 || ledgerRows.length > 0
      : historyRows.some((rows) => Array.isArray(rows) && rows.length > 0);

    return {
      users: usersRows.map(mapUserRow),
      wallets: walletsRows.map(mapWalletRow),
      transactions: txRows.map(mapTransactionRow),
      ledger: ledgerRows.map(mapLedgerRow),
      tokenRequests: [],
      hasFinancialHistory,
      hasTokenRequests: Array.isArray(tokenExistsRows) && tokenExistsRows.length > 0,
      withdrawalRequests: wdReqRows.map(mapWithdrawalRequestRow),
      referralCodes: referralRows.map(mapReferralCodeRow),
      games: gameRows.map(mapGameRow),
      auditLogs: (Array.isArray(auditRows) ? auditRows : []).map(mapAuditLogRow),
    };
  }

  public async seedInitialState(snapshot: StorageSnapshot): Promise<void> {
    if (!this.isReady()) return;
    // Preserve an already-created bootstrap Owner on retries. A fresh genesis still inserts it.
    await this.upsertChunked('users', snapshot.users.map(toUserDbRow), 'id', 'ignore-duplicates');

    // wallets.game_id -> games.id and games.pool_wallet_id -> wallets.id form a cycle.
    // Stage wallet rows with nullable game_id, insert games, then attach the game links.
    // This works over separate PostgREST requests without relying on transaction-scoped
    // deferred constraints, and is safe to retry because all writes are idempotent.
    const walletRows = snapshot.wallets.map(toWalletDbRow);
    const stagedWalletRows = walletRows.map((wallet) => ({ ...wallet, game_id: null }));
    await this.upsertChunked('wallets', stagedWalletRows, 'id', 'merge-duplicates');
    await this.upsertChunked('games', snapshot.games.map(toGameDbRow), 'id', 'merge-duplicates');
    await this.upsertChunked('wallets', walletRows, 'id', 'merge-duplicates');
    await this.upsertChunked(
      'referral_codes',
      snapshot.referralCodes.map(toReferralCodeDbRow),
      'code',
      'ignore-duplicates'
    );
    await this.upsertChunked(
      'wallet_transactions',
      snapshot.transactions.map(toTransactionDbRow),
      'id',
      'ignore-duplicates'
    );
    await this.upsertChunked(
      'ledger_entries',
      snapshot.ledger.map(toLedgerDbRow),
      'id',
      'ignore-duplicates'
    );
    await this.upsertChunked(
      'token_requests',
      snapshot.tokenRequests.map(toTokenRequestDbRow),
      'id',
      'merge-duplicates'
    );
    await this.upsertChunked(
      'withdrawal_requests',
      snapshot.withdrawalRequests.map(toWithdrawalRequestDbRow),
      'id',
      'merge-duplicates'
    );
    await this.upsertChunked(
      'audit_logs',
      snapshot.auditLogs.map(toAuditLogDbRow),
      'id',
      'ignore-duplicates'
    );
  }

  private enqueue(label: string, fn: () => Promise<void>) {
    if (!this.isReady()) return;
    this.writeQueue = this.writeQueue
      .then(() => fn())
      .catch((err) => {
        console.error(
          `Supabase HTTPS persistence failed (${label}):`,
          err instanceof Error ? err.message : String(err)
        );
      });
  }

  public async executeAtomicTransfer(params: {
    transaction: WalletTransaction;
    debitEntry?: LedgerEntry;
    creditEntry: LedgerEntry;
  }): Promise<{
    transaction: WalletTransaction;
    sourceWallet?: Wallet;
    targetWallet: Wallet;
    debitEntry?: LedgerEntry;
    creditEntry: LedgerEntry;
  }> {
    const tx = params.transaction;
    const payload = await this.request<any>('POST', 'rpc/execute_wallet_transfer', {
      body: {
        p_transaction_id: tx.id,
        p_idempotency_key: tx.idempotencyKey,
        p_type: tx.type,
        p_amount: tx.amount,
        p_source_wallet_id: tx.sourceWalletId ?? null,
        p_target_wallet_id: tx.targetWalletId,
        p_metadata: tx.metadata ?? {},
        p_timestamp: tx.createdAt,
        p_debit_entry_id: params.debitEntry?.id ?? null,
        p_debit_description: params.debitEntry?.description ?? null,
        p_credit_entry_id: params.creditEntry.id,
        p_credit_description: params.creditEntry.description,
      },
    });

    if (!payload?.transaction || !payload?.targetWallet || !payload?.creditEntry) {
      throw new Error('ATOMIC_WALLET_RPC_INVALID_RESPONSE');
    }
    this.invalidateWalletReadCache([tx.sourceWalletId, tx.targetWalletId].filter((id): id is string => Boolean(id)));

    return {
      transaction: mapTransactionRow(payload.transaction),
      sourceWallet: payload.sourceWallet ? mapWalletRow(payload.sourceWallet) : undefined,
      targetWallet: mapWalletRow(payload.targetWallet),
      debitEntry: payload.debitEntry ? mapLedgerRow(payload.debitEntry) : undefined,
      creditEntry: mapLedgerRow(payload.creditEntry),
    };
  }

  public persistTransfer(params: {
    transaction: WalletTransaction;
    sourceWallet?: Wallet;
    targetWallet: Wallet;
    debitEntry?: LedgerEntry;
    creditEntry: LedgerEntry;
    updatedGames: GameInfo[];
  }) {
    this.invalidateWalletReadCache([params.sourceWallet?.id, params.targetWallet.id].filter((id): id is string => Boolean(id)));
    const snapshot = {
      transaction: { ...params.transaction },
      sourceWallet: params.sourceWallet ? { ...params.sourceWallet } : undefined,
      targetWallet: { ...params.targetWallet },
      debitEntry: params.debitEntry ? { ...params.debitEntry } : undefined,
      creditEntry: { ...params.creditEntry },
      updatedGames: params.updatedGames.map((g) => ({ ...g })),
    };

    this.enqueue('transfer', async () => {
      if (snapshot.sourceWallet) {
        await this.request(
          'PATCH',
          `wallets?id=eq.${encodeURIComponent(snapshot.sourceWallet.id)}`,
          {
            body: {
              balance: snapshot.sourceWallet.balance,
              updated_at: snapshot.sourceWallet.updatedAt,
            },
            prefer: 'return=minimal',
          }
        );
      }

      await this.request(
        'PATCH',
        `wallets?id=eq.${encodeURIComponent(snapshot.targetWallet.id)}`,
        {
          body: {
            balance: snapshot.targetWallet.balance,
            updated_at: snapshot.targetWallet.updatedAt,
          },
          prefer: 'return=minimal',
        }
      );

      await this.upsertChunked(
        'wallet_transactions',
        [toTransactionDbRow(snapshot.transaction)],
        'id',
        'ignore-duplicates'
      );

      const entries = [snapshot.debitEntry, snapshot.creditEntry]
        .filter((e): e is LedgerEntry => Boolean(e))
        .map(toLedgerDbRow);
      await this.upsertChunked('ledger_entries', entries, 'id', 'ignore-duplicates');

      for (const g of snapshot.updatedGames) {
        await this.request('PATCH', `games?id=eq.${encodeURIComponent(g.id)}`, {
          body: { pool_balance: g.poolBalance },
          prefer: 'return=minimal',
        });
      }
    });
  }

  public persistUserCreated(params: {
    user: StoredUserRecord;
    wallet?: Wallet;
    referral?: ReferralCodeRecord;
  }) {
    if (params.wallet) this.invalidateWalletReadCache([params.wallet.id]);
    const snapshot = {
      user: { ...params.user },
      wallet: params.wallet ? { ...params.wallet } : undefined,
      referral: params.referral ? { ...params.referral } : undefined,
    };

    this.enqueue('user-created', async () => {
      await this.upsertChunked('users', [toUserDbRow(snapshot.user)], 'id', 'merge-duplicates');
      if (snapshot.wallet) await this.upsertChunked('wallets', [toWalletDbRow(snapshot.wallet)], 'id', 'merge-duplicates');
      if (snapshot.referral) {
        await this.upsertChunked(
          'referral_codes',
          [toReferralCodeDbRow(snapshot.referral)],
          'code',
          'ignore-duplicates'
        );
      }
    });
  }

  public async fetchUserPaymentQr(userId: string): Promise<string | null> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    const rows = await this.request<any[]>(
      'GET',
      `users?select=upi_qr_code&id=eq.${encodeURIComponent(userId)}&limit=1`
    );
    return typeof rows?.[0]?.upi_qr_code === 'string' ? rows[0].upi_qr_code : null;
  }

  public async persistUserPassword(userId: string, passwordHash: string, updatedAt: string): Promise<void> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    await this.writeQueue;
    await this.request('PATCH', `users?id=eq.${encodeURIComponent(userId)}`, {
      body: { password_hash: passwordHash, updated_at: updatedAt },
      prefer: 'return=minimal',
    });
  }

  public async persistUserStatus(userId: string, isActive: boolean, updatedAt: string): Promise<void> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    await this.writeQueue;
    await this.request('PATCH', `users?id=eq.${encodeURIComponent(userId)}`, {
      body: { is_active: isActive, updated_at: updatedAt },
      prefer: 'return=minimal',
    });
  }

  public persistUserPaymentDetails(user: StoredUserRecord) {
    const snapshot = { ...user };
    this.enqueue('user-payment-details', async () => {
      await this.request('PATCH', `users?id=eq.${encodeURIComponent(snapshot.id)}`, {
        body: {
          upi_id: snapshot.upiId ?? null,
          ...(snapshot.upiQrCode !== undefined ? { upi_qr_code: snapshot.upiQrCode } : {}),
          payment_account_name: snapshot.paymentAccountName ?? null,
          is_active: snapshot.isActive !== false,
          updated_at: snapshot.updatedAt,
        },
        prefer: 'return=minimal',
      });
    });
  }

  public persistTokenRequest(request: TokenRequest) {
    const snapshot = { ...request };
    this.enqueue('token-request', async () => {
      await this.upsertChunked(
        'token_requests',
        [toTokenRequestDbRow(snapshot)],
        'id',
        'merge-duplicates'
      );
    });
  }

  public async persistTokenRequestAndWait(request: TokenRequest): Promise<void> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    await this.writeQueue;
    await this.upsertChunked(
      'token_requests',
      [toTokenRequestDbRow({ ...request })],
      'id',
      'merge-duplicates'
    );
  }

  public persistWithdrawalRequest(request: WithdrawalRequest) {
    const snapshot = { ...request };
    this.enqueue('withdrawal-request', async () => {
      await this.upsertChunked(
        'withdrawal_requests',
        [toWithdrawalRequestDbRow(snapshot)],
        'id',
        'merge-duplicates'
      );
    });
  }

  public persistAuditLog(log: AuditLog) {
    const snapshot = { ...log };
    this.enqueue('audit-log', async () => {
      await this.upsertChunked(
        'audit_logs',
        [toAuditLogDbRow(snapshot)],
        'id',
        'ignore-duplicates'
      );
    });
  }

  public persistHealthFailure(event: HealthFailureRecord) {
    const snapshot = { ...event };
    this.enqueue('health-failure', async () => {
      await this.upsertChunked(
        'health_failures',
        [toHealthFailureDbRow(snapshot)],
        'id',
        'ignore-duplicates'
      );
    });
  }

  public async assertAviatorSchemaVersion(): Promise<void> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    const rows = await this.request<any[]>(
      'GET',
      'aviator_schema_version?select=version&component=eq.durable_recovery&limit=1'
    );
    if (!Array.isArray(rows) || Number(rows[0]?.version || 0) < 1) {
      throw new Error('AVIATOR_DURABLE_RECOVERY_MIGRATION_REQUIRED: apply 202611270002_aviator_durable_recovery.sql');
    }
    const engineSwitch = await this.request<any[]>(
      'GET',
      'aviator_schema_version?select=version&component=eq.engine_switch&limit=1'
    );
    if (!Array.isArray(engineSwitch) || Number(engineSwitch[0]?.version || 0) < 1) {
      throw new Error('AVIATOR_ENGINE_SWITCH_MIGRATION_REQUIRED: apply 20261130165255_aviator_engine_switch.sql');
    }
  }

  public async getAviatorEngineConfig(): Promise<AviatorEngineConfig> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    const now = Date.now();
    if (this.aviatorEngineConfigCache && this.aviatorEngineConfigCache.expiresAt > now) {
      return { ...this.aviatorEngineConfigCache.value };
    }
    if (this.aviatorEngineConfigRequest) return { ...(await this.aviatorEngineConfigRequest) };

    const generation = this.aviatorEngineConfigGeneration;
    const request = (async (): Promise<AviatorEngineConfig> => {
      const rows = await this.request<any[]>('GET', 'aviator_engine_config?select=active_engine,updated_by,updated_by_username,updated_at&id=eq.1&limit=1');
      const row = Array.isArray(rows) ? rows[0] : null;
      if (!row) throw new Error('AVIATOR_ENGINE_CONFIG_MISSING: apply 20261130165255_aviator_engine_switch.sql');
      return {
        activeEngine: String(row.active_engine) as AviatorEngineConfig['activeEngine'],
        updatedBy: row.updated_by == null ? null : String(row.updated_by),
        updatedByUsername: row.updated_by_username == null ? null : String(row.updated_by_username),
        updatedAt: new Date(row.updated_at).toISOString(),
      };
    })();
    this.aviatorEngineConfigRequest = request;
    try {
      const value = await request;
      if (generation === this.aviatorEngineConfigGeneration) {
        this.aviatorEngineConfigCache = {
          value,
          expiresAt: Date.now() + SupabaseHttpsStore.AVIATOR_ENGINE_CONFIG_CACHE_TTL_MS,
        };
      }
      return { ...value };
    } finally {
      if (this.aviatorEngineConfigRequest === request) this.aviatorEngineConfigRequest = null;
    }
  }

  public async setAviatorEngineConfig(activeEngine: AviatorEngineConfig['activeEngine'], actorId: string, actorUsername: string): Promise<AviatorEngineConfig> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    const row = await this.request<any>('POST', 'rpc/set_aviator_engine_config', {
      body: { p_active_engine: activeEngine, p_actor_id: actorId, p_actor_username: actorUsername },
    });
    const config = Array.isArray(row) ? row[0] : row;
    if (!config?.activeEngine) throw new Error('AVIATOR_ENGINE_CONFIG_INVALID_RESPONSE');
    const updated: AviatorEngineConfig = {
      activeEngine: config.activeEngine,
      updatedBy: config.updatedBy ?? null,
      updatedByUsername: config.updatedByUsername ?? null,
      updatedAt: new Date(config.updatedAt).toISOString(),
    };
    this.aviatorEngineConfigGeneration += 1;
    this.aviatorEngineConfigCache = {
      value: updated,
      expiresAt: Date.now() + SupabaseHttpsStore.AVIATOR_ENGINE_CONFIG_CACHE_TTL_MS,
    };
    this.aviatorEngineConfigRequest = null;
    return updated;
  }

  public async fetchLatestAviatorRound(): Promise<AviatorRoundRecord | null> {
    if (!this.isReady()) return null;
    const rows = await this.request<any[]>('GET', 'aviator_rounds?select=*&order=round_number.desc&limit=1');
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row) return null;
    return {
      id: String(row.id), roundNumber: Number(row.round_number), status: String(row.status),
      multiplier: Number(row.multiplier), crashMultiplier: Number(row.crash_multiplier),
      algorithmVersion: String(row.algorithm_version || 'HMAC_V1') as AviatorRoundRecord['algorithmVersion'],
      waitingEndsAtMs: row.waiting_ends_at_ms == null ? null : Number(row.waiting_ends_at_ms),
      startedAtMs: row.started_at_ms == null ? null : Number(row.started_at_ms),
      crashedAtMs: row.crashed_at_ms == null ? null : Number(row.crashed_at_ms),
      totalBetsCount: Number(row.total_bets_count || 0), totalBetAmount: String(row.total_bet_amount || '0'),
      tickSequence: Number(row.tick_sequence || 0), serverSeed: String(row.server_seed),
      serverSeedHash: String(row.server_seed_hash), createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
    };
  }

  public async persistAviatorRound(round: AviatorRoundRecord, workerId: string, fencingToken: number): Promise<void> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    const fingerprintKey = `aviator:${round.id}:${workerId}:${fencingToken}`;
    // Undefined timestamp values are omitted by JSON.stringify, without mutating the typed record.
    const durableState = { ...round, createdAt: undefined, updatedAt: undefined };
    const fingerprint = createHash('sha256').update(JSON.stringify(durableState)).digest('hex');
    if (this.durableRoundFingerprints.get(fingerprintKey) === fingerprint) return;
    await this.request('POST','rpc/persist_aviator_round_fenced',{
      body:{p_round:round,p_worker_id:workerId,p_fencing_token:fencingToken},
      metricSource:`persistAviatorRound:${round.status}`,
    });
    this.durableRoundFingerprints.set(fingerprintKey, fingerprint);
    if (this.durableRoundFingerprints.size > 500) {
      const oldestKey = this.durableRoundFingerprints.keys().next().value;
      if (oldestKey) this.durableRoundFingerprints.delete(oldestKey);
    }
  }

  private mapAviatorBetRow(row: any): AviatorBet {
    return {
      id:String(row.id),roundId:String(row.round_id),userId:String(row.user_id),
      username:String(row.username),betAmount:String(row.bet_amount),
      autoCashoutMultiplier:row.auto_cashout_multiplier == null ? null : Number(row.auto_cashout_multiplier),
      cashedOutMultiplier:row.cashed_out_multiplier == null ? null : Number(row.cashed_out_multiplier),
      winAmount:row.win_amount == null ? null : String(row.win_amount),
      status:String(row.status) as AviatorBet['status'],
      createdAt:new Date(row.created_at).toISOString(),
    };
  }

  public async fetchAviatorBets(roundId?: string): Promise<AviatorBet[]> {
    if (!this.isReady()) return [];
    const filter = roundId ? `&round_id=eq.${encodeURIComponent(roundId)}` : '';
    const rows = await this.selectAll('aviator_bets', `select=*&order=created_at.asc${filter}`);
    return rows.map((row) => this.mapAviatorBetRow(row));
  }

  public async findAviatorBetByIdempotencyKey(key: string): Promise<AviatorBet | null> {
    if (!this.isReady() || !key) return null;
    const rows = await this.request<any[]>(
      'GET',
      `aviator_bets?select=*&idempotency_key=eq.${encodeURIComponent(key)}&limit=1`
    );
    return Array.isArray(rows) && rows[0] ? this.mapAviatorBetRow(rows[0]) : null;
  }

  public async persistGameRound(round: DurableGameRoundRecord, workerId: string, fencingToken: number): Promise<void> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    const fingerprintKey = `game:${round.id}:${workerId}:${fencingToken}`;
    const durableState = { ...round };
    delete durableState.updatedAt;
    const fingerprint = createHash('sha256').update(JSON.stringify(durableState)).digest('hex');
    if (this.durableRoundFingerprints.get(fingerprintKey) === fingerprint) return;
    await this.request('POST','rpc/persist_game_round_fenced',{
      body:{p_round:round,p_worker_id:workerId,p_fencing_token:fencingToken},
      metricSource:`persistGameRound:${round.engineKey}:${round.status}`,
    });
    this.durableRoundFingerprints.set(fingerprintKey, fingerprint);
    if (this.durableRoundFingerprints.size > 500) {
      const oldestKey = this.durableRoundFingerprints.keys().next().value;
      if (oldestKey) this.durableRoundFingerprints.delete(oldestKey);
    }
  }

  public async fetchLatestGameRound(gameId: string): Promise<DurableGameRoundRecord | null> {
    if (!this.isReady()) return null;
    const rows=await this.request<any[]>('GET',
      `game_rounds?select=*&game_id=eq.${encodeURIComponent(gameId)}&order=round_number.desc&limit=1`);
    const row=Array.isArray(rows) ? rows[0] : null;
    if (!row) return null;
    return {
      id:String(row.id),gameId:String(row.game_id),engineKey:String(row.engine_key) as DurableGameRoundRecord['engineKey'],
      roundNumber:Number(row.round_number),status:String(row.status) as DurableGameRoundRecord['status'],
      state:row.state && typeof row.state==='object' ? row.state : {},
      startsAt:row.starts_at ?? null,bettingClosesAt:row.betting_closes_at ?? null,
      endsAt:row.ends_at ?? null,updatedAt:row.updated_at,
    };
  }

  public async fetchRecentRouletteHistory(limit = 30): Promise<Array<{ number: number; color: 'red' | 'black' | 'green'; timestamp: string }>> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    const safeLimit = Math.min(30, Math.max(1, Math.floor(limit)));
    const rows = await this.request<any[]>('GET',
      `game_rounds?select=state,updated_at&game_id=eq.game-roulette&status=eq.SETTLED&order=round_number.desc&limit=${safeLimit}`);
    return (Array.isArray(rows) ? rows : []).flatMap((row: any) => {
      const round = row.state?.round ?? {};
      const number = Number(round.winningNumber);
      const color = round.color;
      if (!Number.isInteger(number) || number < 0 || number > 36 ||
          !['red', 'black', 'green'].includes(color)) return [];
      return [{ number, color, timestamp: new Date(row.updated_at).toISOString() }];
    });
  }

  public async fetchPlayerGameHistory(userId: string, gameId: string, gameCode: string, limit = 100, username = ''): Promise<any[]> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
    if (gameCode === 'aviator') {
      const rows = await this.request<any[]>('GET',
        `aviator_bets?select=id,round_id,round_number,bet_amount,auto_cashout_multiplier,cashed_out_multiplier,win_amount,status,created_at,settled_at&user_id=eq.${encodeURIComponent(userId)}&order=created_at.desc&limit=${safeLimit}`);
      return (Array.isArray(rows) ? rows : []).map((row: any) => ({
        id: String(row.id), roundId: String(row.round_id), roundNumber: Number(row.round_number),
        amount: String(row.bet_amount), autoCashoutMultiplier: row.auto_cashout_multiplier == null ? null : Number(row.auto_cashout_multiplier),
        cashedOutMultiplier: row.cashed_out_multiplier == null ? null : Number(row.cashed_out_multiplier),
        payout: String(row.win_amount ?? '0'), status: String(row.status),
        createdAt: row.created_at, settledAt: row.settled_at ?? null, betData: {},
      }));
    }
    const rows = await this.request<any[]>('GET',
      `game_bets?select=id,round_id,amount,payout,status,bet_data,created_at,settled_at,round:game_rounds!inner(round_number,state)&user_id=eq.${encodeURIComponent(userId)}&game_id=eq.${encodeURIComponent(gameId)}&order=created_at.desc&limit=${safeLimit}`);
    return (Array.isArray(rows) ? rows : []).map((row: any) => ({
      id: String(row.id), roundId: String(row.round_id), roundNumber: Number(row.round?.round_number ?? 0),
      amount: String(row.amount), payout: String(row.payout ?? '0'), status: String(row.status),
      betData: row.bet_data ?? {}, roundResult: row.round?.state?.round ?? row.round?.state ?? {},
      createdAt: row.created_at, settledAt: row.settled_at ?? null,
    }));
  }

  public async fetchAdminProfitLoss(adminId: string): Promise<any> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    const result = await this.request<any>('POST', 'rpc/get_admin_profit_loss', {
      body: { p_admin_id: adminId },
    });
    return Array.isArray(result) ? result[0] ?? {} : result ?? {};
  }

  public async fetchAdminTop10Leaderboards(adminId: string): Promise<any> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    const result = await this.request<any>('POST', 'rpc/get_admin_top10_leaderboards', {
      body: { p_admin_id: adminId },
    });
    return Array.isArray(result) ? result[0] ?? {} : result ?? {};
  }

  public async fetchAdminClientGameActivity(adminId: string, clientId: string): Promise<any> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    const result = await this.request<any>('POST', 'rpc/get_admin_client_game_activity', {
      body: { p_admin_id: adminId, p_client_id: clientId },
    });
    return Array.isArray(result) ? result[0] ?? {} : result ?? {};
  }

  public async fetchDurableGameBets(roundId: string): Promise<any[]> {
    if (!this.isReady()) return [];
    const rows=await this.request<any[]>('GET',
      `game_bets?select=*&round_id=eq.${encodeURIComponent(roundId)}&order=created_at.asc,id.asc`);
    return (Array.isArray(rows) ? rows : []).map((row:any)=>({
      id:String(row.id),gameId:String(row.game_id),roundId:String(row.round_id),userId:String(row.user_id),
      sourceWalletId:String(row.source_wallet_id),escrowWalletId:String(row.escrow_wallet_id),
      amount:String(row.amount),status:String(row.status),betData:row.bet_data ?? {},
      payout:String(row.payout ?? '0'),idempotencyKey:String(row.idempotency_key),
      createdAt:row.created_at,settledAt:row.settled_at ?? null,
    }));
  }

  public async placeDurableGameBet(input: DurableGameBetInput): Promise<any> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    const result = await this.request('POST','rpc/place_game_bet_atomic',{
      body:{
        p_bet_id:input.id,p_game_id:input.gameId,p_round_id:input.roundId,p_user_id:input.userId,
        p_source_wallet_id:input.sourceWalletId,p_escrow_wallet_id:input.escrowWalletId,
        p_amount:input.amount,p_idempotency_key:input.idempotencyKey,p_bet_data:input.betData,
        p_worker_id:input.workerId,p_fencing_token:input.fencingToken,
      },
    });
    this.invalidateWalletReadCache([input.sourceWalletId, input.escrowWalletId]);
    return result;
  }

  public async placeDurableGameBets(inputs: DurableGameBetInput[]): Promise<any[]> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > 100) throw new Error('INVALID_GAME_BET_BATCH');
    const result=await this.request<any>('POST','rpc/place_game_bets_atomic',{
      body:{p_bets:inputs.map((input)=>({
        id:input.id,gameId:input.gameId,roundId:input.roundId,userId:input.userId,
        sourceWalletId:input.sourceWalletId,escrowWalletId:input.escrowWalletId,
        amount:input.amount,idempotencyKey:input.idempotencyKey,betData:input.betData,
        workerId:input.workerId,fencingToken:input.fencingToken,
      }))},
    });
    this.invalidateWalletReadCache();
    return Array.isArray(result) ? result : [];
  }

  public async settleDurableGameBet(input: DurableGameSettlementInput): Promise<any> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    const result = await this.request('POST','rpc/settle_game_bet_atomic',{
      body:{
        p_settlement_id:input.id,p_bet_id:input.betId,p_idempotency_key:input.idempotencyKey,
        p_outcome:input.outcome,p_payout:input.payout,p_result_data:input.resultData,
        p_worker_id:input.workerId,p_fencing_token:input.fencingToken,
      },
    });
    this.invalidateWalletReadCache();
    return result;
  }

  public async acquireGameWorkerLease(key:string,workerId:string,leaseSeconds=15):Promise<number | null> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    const result=await this.request<any>('POST','rpc/acquire_game_worker_lease',{
      body:{p_lease_key:key,p_worker_id:workerId,p_lease_seconds:leaseSeconds},
      metricSource:`worker-lease:acquire:${key}`,
    });
    const token=Array.isArray(result) ? result[0] : result;
    const numeric=Number(token);
    return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : null;
  }

  public async releaseGameWorkerLease(key:string,workerId:string):Promise<boolean> {
    if (!this.isReady()) return false;
    const result=await this.request<any>('POST','rpc/release_game_worker_lease',{
      body:{p_lease_key:key,p_worker_id:workerId},
      metricSource:`worker-lease:release:${key}`,
    });
    return result === true;
  }

  public async getTierBonusPoolSummary(): Promise<any> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    const result = await this.request<any>('POST','rpc/get_tier_bonus_pool_summary',{body:{}});
    return Array.isArray(result) ? result[0] ?? {} : result ?? {};
  }

  public async getPlayerTierStatus(playerId: string): Promise<any> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    const result = await this.request<any>('POST','rpc/get_player_tier_status',{body:{p_player_id:playerId}});
    return Array.isArray(result) ? result[0] ?? {} : result ?? {};
  }

  public async allocateTierBonusPool(amount: string, idempotencyKey: string, ownerId: string): Promise<any> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    const result = await this.request<any>('POST','rpc/owner_allocate_tier_bonus_pool',{
      body:{p_amount:amount,p_idempotency_key:idempotencyKey,p_owner_id:ownerId},
    });
    return Array.isArray(result) ? result[0] ?? {} : result ?? {};
  }

  public async confirmTierBonusPayout(ownerId: string): Promise<any> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    const result = await this.request<any>('POST','rpc/owner_confirm_tier_bonus_payout',{body:{p_owner_id:ownerId}});
    return Array.isArray(result) ? result[0] ?? {} : result ?? {};
  }

  public async getReferralPoolSummary(): Promise<any> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    const result = await this.request<any>('POST','rpc/get_referral_pool_summary',{body:{}});
    return Array.isArray(result) ? result[0] ?? {} : result ?? {};
  }

  public async allocateReferralPool(amount: string, idempotencyKey: string, ownerId: string): Promise<any> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    const result = await this.request<any>('POST','rpc/owner_allocate_referral_pool',{
      body:{p_amount:amount,p_idempotency_key:idempotencyKey,p_owner_id:ownerId},
    });
    return Array.isArray(result) ? result[0] ?? {} : result ?? {};
  }

  public async confirmReferralPayout(ownerId: string): Promise<any> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    const result = await this.request<any>('POST','rpc/owner_confirm_referral_payout',{body:{p_owner_id:ownerId}});
    return Array.isArray(result) ? result[0] ?? {} : result ?? {};
  }

  public async creditReferralWelcomeBonus(requestId: string): Promise<any> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    const result = await this.request<any>('POST','rpc/credit_referral_welcome_bonus',{body:{p_request_id:requestId}});
    return Array.isArray(result) ? result[0] ?? {} : result ?? {};
  }

  public async getReferralWelcomeBonusStatus(playerId: string): Promise<any> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    const result = await this.request<any>('POST','rpc/get_referral_welcome_bonus_status',{body:{p_player_id:playerId}});
    return Array.isArray(result) ? result[0] ?? {} : result ?? {};
  }

  public async getPlayerReferrerBonusHistory(userId: string): Promise<Array<{ referredPlayerUserId: string; amount: string; creditedAt: string }>> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    const rows = await this.request<any[]>(
      'GET',
      `referral_referrer_bonuses?select=referred_player_user_id,amount,credited_at&referrer_user_id=eq.${encodeURIComponent(userId)}&order=credited_at.desc&limit=100`
    );
    return (Array.isArray(rows) ? rows : []).map((row) => ({
      referredPlayerUserId: String(row.referred_player_user_id),
      amount: String(row.amount ?? '0'),
      creditedAt: String(row.credited_at),
    }));
  }

  public async getPlayerReferralCommissionStats(userId: string): Promise<any> {
    if (!this.isReady()) throw new Error('SUPABASE_HTTPS_NOT_READY');
    const result = await this.request<any>('POST','rpc/get_player_referral_commission_stats',{
      body:{p_user_id:userId},
    });
    return Array.isArray(result) ? result[0] ?? {} : result ?? {};
  }

  public async fetchHealthFailures(limit = 100): Promise<HealthFailureRecord[] | null> {
    if (!this.isReady()) return null;
    try {
      const bounded = Math.min(250, Math.max(1, Math.floor(limit)));
      const rows = await this.request<any[]>(
        'GET',
        `health_failures?select=*&order=occurred_at.desc&limit=${bounded}`
      );
      return (Array.isArray(rows) ? rows : []).map(mapHealthFailureRow);
    } catch {
      return null;
    }
  }

  public async flushAndClose(): Promise<void> {
    flushSupabaseHttpMetrics();
    try {
      await this.writeQueue;
    } catch {
      // Ignore pending write error during shutdown
    }
    this.ready = false;
  }
}
