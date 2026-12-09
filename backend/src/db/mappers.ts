import {
  AuditLog,
  GameInfo,
  GameStatus,
  LedgerDirection,
  LedgerEntry,
  TokenRequest,
  TokenRequestStatus,
  TransactionType,
  UserRole,
  Wallet,
  WalletTransaction,
  WalletType,
  WithdrawalRequest,
  WithdrawalRequestStatus,
} from '../../../shared/src/types';
import type { HealthFailureRecord, ReferralCodeRecord, StoredUserRecord } from './postgres';

export function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && value.length > 0) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : value;
  }
  return new Date().toISOString();
}

export function toBigIntString(value: unknown): string {
  if (typeof value === 'bigint') return value.toString();
  // PostgreSQL NUMERIC is returned as a string by pg. Preserve fractional
  // digits exactly; truncating here silently discarded paise from every read.
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '0';
    return value.toFixed(2);
  }
  const str = String(value ?? '0').trim();
  if (!str) return '0';
  if (!/^-?\d+(?:\.\d+)?$/.test(str)) return '0';
  return str;
}

export function mapUserRow(r: any): StoredUserRecord {
  return {
    id: r.id,
    username: r.username,
    email: r.email,
    passwordHash: r.password_hash,
    role: r.role as UserRole,
    parentId: r.parent_id ?? null,
    referredBy: r.referred_by ?? null,
    referralCode: r.referral_code ?? undefined,
    upiId: r.upi_id ?? undefined,
    upiQrCode: r.upi_qr_code ?? undefined,
    paymentAccountName: r.payment_account_name ?? undefined,
    isActive: r.is_active !== false,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

export function toUserDbRow(u: StoredUserRecord) {
  return {
    id: u.id,
    username: u.username,
    email: u.email,
    password_hash: u.passwordHash,
    role: u.role,
    parent_id: u.parentId ?? null,
    referred_by: u.referredBy ?? null,
    referral_code: u.referralCode ?? null,
    upi_id: u.upiId ?? null,
    upi_qr_code: u.upiQrCode ?? null,
    payment_account_name: u.paymentAccountName ?? null,
    is_active: u.isActive !== false,
    created_at: u.createdAt,
    updated_at: u.updatedAt,
  };
}

export function mapWalletRow(r: any): Wallet {
  return {
    id: r.id,
    userId: r.user_id ?? null,
    walletType: r.wallet_type as WalletType,
    gameId: r.game_id ?? undefined,
    balance: toBigIntString(r.balance),
    reservedBalance: toBigIntString(r.reserved_balance),
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

export function toWalletDbRow(w: Wallet) {
  return {
    id: w.id,
    user_id: w.userId ?? null,
    wallet_type: w.walletType,
    game_id: w.gameId ?? null,
    balance: w.balance,
    reserved_balance: w.reservedBalance,
    created_at: w.createdAt,
    updated_at: w.updatedAt,
  };
}

export function mapTransactionRow(r: any): WalletTransaction {
  return {
    id: r.id,
    idempotencyKey: r.idempotency_key,
    type: r.type as TransactionType,
    amount: toBigIntString(r.amount),
    sourceWalletId: r.source_wallet_id ?? null,
    targetWalletId: r.target_wallet_id ?? null,
    status: (r.status || 'COMPLETED') as 'COMPLETED' | 'FAILED',
    metadata: r.metadata ?? undefined,
    createdAt: toIso(r.created_at),
  };
}

export function toTransactionDbRow(tx: WalletTransaction) {
  return {
    id: tx.id,
    idempotency_key: tx.idempotencyKey,
    type: tx.type,
    amount: tx.amount,
    source_wallet_id: tx.sourceWalletId ?? null,
    target_wallet_id: tx.targetWalletId ?? null,
    status: tx.status,
    metadata: tx.metadata ?? null,
    created_at: tx.createdAt,
  };
}

export function mapLedgerRow(r: any): LedgerEntry {
  return {
    id: r.id,
    transactionId: r.transaction_id,
    walletId: r.wallet_id,
    direction: r.direction as LedgerDirection,
    amount: toBigIntString(r.amount),
    balanceAfter: toBigIntString(r.balance_after),
    description: r.description,
    timestamp: toIso(r.timestamp),
  };
}

export function toLedgerDbRow(entry: LedgerEntry) {
  return {
    id: entry.id,
    transaction_id: entry.transactionId,
    wallet_id: entry.walletId,
    direction: entry.direction,
    amount: entry.amount,
    balance_after: entry.balanceAfter,
    description: entry.description,
    timestamp: entry.timestamp,
  };
}

export function mapTokenRequestRow(r: any): TokenRequest {
  return {
    id: r.id,
    requesterId: r.requester_id,
    requesterUsername: r.requester_username,
    requesterRole: r.requester_role as UserRole,
    approverId: r.approver_id,
    approverUsername: r.approver_username,
    amount: toBigIntString(r.amount),
    status: r.status as TokenRequestStatus,
    note: r.note ?? undefined,
    proofScreenshot: r.proof_screenshot ?? undefined,
    decisionNote: r.decision_note ?? undefined,
    transactionId: r.transaction_id ?? undefined,
    createdAt: toIso(r.created_at),
    resolvedAt: r.resolved_at ? toIso(r.resolved_at) : undefined,
  };
}

export function toTokenRequestDbRow(req: TokenRequest) {
  return {
    id: req.id,
    requester_id: req.requesterId,
    requester_username: req.requesterUsername,
    requester_role: req.requesterRole,
    approver_id: req.approverId,
    approver_username: req.approverUsername,
    amount: req.amount,
    status: req.status,
    note: req.note ?? null,
    proof_screenshot: req.proofScreenshot ?? null,
    decision_note: req.decisionNote ?? null,
    transaction_id: req.transactionId ?? null,
    created_at: req.createdAt,
    resolved_at: req.resolvedAt ?? null,
  };
}

export function mapWithdrawalRequestRow(r: any): WithdrawalRequest {
  return {
    id: r.id,
    requesterId: r.requester_id,
    requesterUsername: r.requester_username,
    approverId: r.approver_id,
    approverUsername: r.approver_username,
    superAdminId: r.super_admin_id,
    superAdminUsername: r.super_admin_username,
    amount: toBigIntString(r.amount),
    upiNumber: r.upi_number ?? undefined,
    upiId: r.upi_id ?? undefined,
    qrCodeImage: r.qr_code_image ?? undefined,
    note: r.note ?? undefined,
    status: r.status as WithdrawalRequestStatus,
    decisionNote: r.decision_note ?? undefined,
    lockTransactionId: r.lock_transaction_id ?? undefined,
    transactionId: r.transaction_id ?? undefined,
    createdAt: toIso(r.created_at),
    resolvedAt: r.resolved_at ? toIso(r.resolved_at) : undefined,
  };
}

export function toWithdrawalRequestDbRow(wd: WithdrawalRequest) {
  return {
    id: wd.id,
    requester_id: wd.requesterId,
    requester_username: wd.requesterUsername,
    approver_id: wd.approverId,
    approver_username: wd.approverUsername,
    super_admin_id: wd.superAdminId,
    super_admin_username: wd.superAdminUsername,
    amount: wd.amount,
    upi_number: wd.upiNumber ?? null,
    upi_id: wd.upiId ?? null,
    qr_code_image: wd.qrCodeImage ?? null,
    note: wd.note ?? null,
    status: wd.status,
    decision_note: wd.decisionNote ?? null,
    lock_transaction_id: wd.lockTransactionId ?? null,
    transaction_id: wd.transactionId ?? null,
    created_at: wd.createdAt,
    resolved_at: wd.resolvedAt ?? null,
  };
}

export function mapReferralCodeRow(r: any): ReferralCodeRecord {
  return {
    code: r.code,
    ownerUserId: r.owner_user_id,
    adminId: r.admin_id,
    active: Boolean(r.active),
  };
}

export function toReferralCodeDbRow(ref: ReferralCodeRecord) {
  return {
    code: ref.code,
    owner_user_id: ref.ownerUserId,
    admin_id: ref.adminId,
    active: ref.active,
  };
}

export function mapGameRow(r: any): GameInfo {
  return {
    id: r.id,
    name: r.name,
    code: r.code,
    status: r.status as GameStatus,
    poolWalletId: r.pool_wallet_id,
    poolBalance: toBigIntString(r.pool_balance),
    minBet: r.min_bet,
    maxBet: r.max_bet,
    description: r.description,
    iconName: r.icon_name,
    route: r.route,
  };
}

export function toGameDbRow(g: GameInfo) {
  return {
    id: g.id,
    name: g.name,
    code: g.code,
    status: g.status,
    pool_wallet_id: g.poolWalletId,
    pool_balance: g.poolBalance,
    min_bet: g.minBet,
    max_bet: g.maxBet,
    description: g.description,
    icon_name: g.iconName,
    route: g.route,
  };
}

export function mapAuditLogRow(r: any): AuditLog {
  return {
    id: r.id,
    actorId: r.actor_id,
    actorUsername: r.actor_username,
    actorRole: r.actor_role as UserRole,
    action: r.action,
    targetType: r.target_type,
    targetId: r.target_id,
    details: (r.details && typeof r.details === 'object' ? r.details : {}) as Record<string, any>,
    timestamp: toIso(r.timestamp),
  };
}

export function toAuditLogDbRow(log: AuditLog) {
  return {
    id: log.id,
    actor_id: log.actorId,
    actor_username: log.actorUsername,
    actor_role: log.actorRole,
    action: log.action,
    target_type: log.targetType,
    target_id: log.targetId,
    details: log.details || {},
    timestamp: log.timestamp,
  };
}

export function mapHealthFailureRow(r: any): HealthFailureRecord {
  return {
    id: r.id,
    occurredAt: toIso(r.occurred_at),
    requestId: r.request_id,
    method: r.method,
    path: r.path,
    statusCode: Number(r.status_code),
    durationMs: Number(r.duration_ms),
    component: r.component,
    reasonCode: r.reason_code,
    reason: r.reason,
    recovery: r.recovery,
  };
}

export function toHealthFailureDbRow(event: HealthFailureRecord) {
  return {
    id: event.id,
    occurred_at: event.occurredAt,
    request_id: event.requestId,
    method: event.method,
    path: event.path,
    status_code: event.statusCode,
    duration_ms: event.durationMs,
    component: event.component,
    reason_code: event.reasonCode,
    reason: event.reason,
    recovery: event.recovery,
  };
}
