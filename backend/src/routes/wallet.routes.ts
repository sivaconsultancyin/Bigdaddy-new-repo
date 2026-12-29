import { Router, Response } from 'express';
import { db } from '../db/storage';
import { authenticateJWT, requireRole, AuthenticatedRequest } from '../middleware/auth.middleware';
import { directTransferSchema } from '../../../shared/src/schemas';
import { UserRole, TransactionType } from '../../../shared/src/types';
import { backendWalletService } from '../services/wallet.service';
import { postgresStore } from '../db/postgres';

export const walletRouter = Router();

// GET /api/wallet/my-wallet
walletRouter.get('/my-wallet', authenticateJWT, async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user!;
  try {
    // Always read the latest balance from Supabase/PostgreSQL. Game bet and
    // settlement RPCs do not update the in-memory wallet cache.
    const wallet = await backendWalletService.getWalletByUserId(user.id, user.role);
    if (!wallet) {
      return res.status(404).json({ error: 'Wallet not found' });
    }
    return res.json({ wallet });
  } catch (err: any) {
    console.error('[wallet] Failed to load authoritative wallet balance:', err);
    return res.status(503).json({ error: 'Wallet balance temporarily unavailable' });
  }
});

// GET /api/wallet/summary (OWNER only)
// Verifies 10B invariant and returns breakdowns
walletRouter.get('/summary', authenticateJWT, requireRole(UserRole.OWNER), (req: AuthenticatedRequest, res: Response) => {
  try {
    const summary = db.getSupplySummary();
    return res.json(summary);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// GET /api/wallet/referral-pool (OWNER only)
walletRouter.get('/referral-pool', authenticateJWT, requireRole(UserRole.OWNER), async (_req: AuthenticatedRequest, res: Response) => {
  try {
    return res.json(await postgresStore.getReferralPoolSummary());
  } catch (err: any) {
    console.error('[wallet] Referral pool summary failed:', err);
    return res.status(503).json({ error: 'REFERRAL_POOL_UNAVAILABLE' });
  }
});

// POST /api/wallet/referral-pool (OWNER only)
walletRouter.post('/referral-pool', authenticateJWT, requireRole(UserRole.OWNER), async (req: AuthenticatedRequest, res: Response) => {
  const amount = String(req.body?.amount ?? '').trim();
  if (!/^(?:0|[1-9][0-9]{0,14})(?:\.[0-9]{1,2})?$/.test(amount) || Number(amount) <= 0) {
    return res.status(400).json({ error: 'Amount must be greater than zero with up to 2 decimal places' });
  }
  const idempotencyKey = req.header('Idempotency-Key')?.trim();
  if (!idempotencyKey) return res.status(400).json({ error: 'IDEMPOTENCY_KEY_REQUIRED' });
  try {
    const result = await postgresStore.allocateReferralPool(amount,idempotencyKey,req.user!.id);
    db.logAudit({
      actorId:req.user!.id,actorUsername:req.user!.username,actorRole:req.user!.role,
      action:'REFERRAL_POOL_ALLOCATION',targetType:'WALLET',targetId:'wallet-system-referral-pool',
      details:{amount,idempotencyKey,poolBalance:result?.poolBalance},
    });
    return res.json(result);
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'REFERRAL_POOL_ALLOCATION_FAILED' });
  }
});

// POST /api/wallet/referral-pool/confirm-payout (OWNER only)
walletRouter.post('/referral-pool/confirm-payout', authenticateJWT, requireRole(UserRole.OWNER), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await postgresStore.confirmReferralPayout(req.user!.id);
    db.logAudit({
      actorId:req.user!.id,actorUsername:req.user!.username,actorRole:req.user!.role,
      action:'REFERRAL_COMMISSION_PAYOUT_CONFIRMED',targetType:'WALLET',
      targetId:'wallet-system-referral-pool',details:result,
    });
    return res.json(result);
  } catch (err:any) {
    console.error('[wallet] Owner-confirmed referral payout failed:',err);
    return res.status(400).json({error:err.message || 'REFERRAL_PAYOUT_FAILED'});
  }
});

// Owner-managed Tier Bonus Pool. The Player tier endpoint is session-scoped.
walletRouter.get('/tier-bonus-pool', authenticateJWT, requireRole(UserRole.OWNER), async (_req: AuthenticatedRequest, res: Response) => {
  try { return res.json(await postgresStore.getTierBonusPoolSummary()); }
  catch (err: any) {
    console.error('[wallet] Tier bonus pool summary failed:', err);
    return res.status(503).json({ error: 'TIER_BONUS_POOL_UNAVAILABLE' });
  }
});

walletRouter.post('/tier-bonus-pool', authenticateJWT, requireRole(UserRole.OWNER), async (req: AuthenticatedRequest, res: Response) => {
  const amount = String(req.body?.amount ?? '').trim();
  if (!/^(?:0|[1-9][0-9]{0,14})(?:\.[0-9]{1,2})?$/.test(amount) || Number(amount) <= 0) {
    return res.status(400).json({ error: 'Amount must be greater than zero with up to 2 decimal places' });
  }
  const idempotencyKey = req.header('Idempotency-Key')?.trim();
  if (!idempotencyKey) return res.status(400).json({ error: 'IDEMPOTENCY_KEY_REQUIRED' });
  try {
    const result = await postgresStore.allocateTierBonusPool(amount,idempotencyKey,req.user!.id);
    db.logAudit({
      actorId:req.user!.id,actorUsername:req.user!.username,actorRole:req.user!.role,
      action:'TIER_BONUS_POOL_ALLOCATION',targetType:'WALLET',targetId:'wallet-system-tier-bonus-pool',
      details:{amount,idempotencyKey,poolBalance:result?.poolBalance},
    });
    return res.json(result);
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'TIER_BONUS_POOL_ALLOCATION_FAILED' });
  }
});

walletRouter.post('/tier-bonus-pool/confirm-distribute', authenticateJWT, requireRole(UserRole.OWNER), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await postgresStore.confirmTierBonusPayout(req.user!.id);
    db.logAudit({
      actorId:req.user!.id,actorUsername:req.user!.username,actorRole:req.user!.role,
      action:'TIER_WEEKEND_BONUS_DISTRIBUTION_CONFIRMED',targetType:'WALLET',
      targetId:'wallet-system-tier-bonus-pool',details:result,
    });
    return res.json(result);
  } catch (err: any) {
    console.error('[wallet] Tier weekend bonus distribution failed:',err);
    return res.status(400).json({ error:err.message || 'TIER_BONUS_DISTRIBUTION_FAILED' });
  }
});

walletRouter.get('/my-tier', authenticateJWT, requireRole(UserRole.PLAYER), async (req: AuthenticatedRequest, res: Response) => {
  try { return res.json(await postgresStore.getPlayerTierStatus(req.user!.id)); }
  catch (err: any) {
    console.error('[wallet] Player tier status failed:',err);
    return res.status(503).json({ error:'PLAYER_TIER_STATUS_UNAVAILABLE' });
  }
});

// GET /api/wallet/ledger
// Double-entry ledger audit trail
walletRouter.get('/ledger', authenticateJWT, async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user!;
  const limit = user.role === UserRole.OWNER ? 100 : 50;
  try {
    let cursor: { timestamp: string; id: string } | undefined;
    const rawCursor = typeof req.query.cursor === 'string' ? req.query.cursor : '';
    if (rawCursor) {
      if (rawCursor.length > 512) return res.status(400).json({ error: 'INVALID_LEDGER_CURSOR' });
      try {
        const decoded = Buffer.from(rawCursor, 'base64url').toString('utf8');
        const separator = decoded.indexOf('\\n');
        const timestamp = decoded.slice(0, separator);
        const id = decoded.slice(separator + 1);
        if (
          separator <= 0 ||
          !Number.isFinite(Date.parse(timestamp)) ||
          !id ||
          id.length > 200
        ) {
          return res.status(400).json({ error: 'INVALID_LEDGER_CURSOR' });
        }
        cursor = { timestamp, id };
      } catch {
        return res.status(400).json({ error: 'INVALID_LEDGER_CURSOR' });
      }
    }

    const walletId = user.role === UserRole.OWNER ? undefined : db.getWalletByUserId(user.id)?.id;
    if (user.role !== UserRole.OWNER && !walletId) {
      return res.json({ entries: [], nextCursor: null });
    }

    const entries = await db.getLedgerEntriesAsync(walletId, limit, cursor);
    const lastEntry = entries[entries.length - 1];
    const nextCursor = entries.length === limit && lastEntry
      ? Buffer.from(`${lastEntry.timestamp}\\n${lastEntry.id}`, 'utf8').toString('base64url')
      : null;
    return res.json({ entries, nextCursor });
  } catch (err) {
    console.error('[wallet] Failed to load ledger page:', err);
    return res.status(503).json({ error: 'LEDGER_TEMPORARILY_UNAVAILABLE' });
  }
});

// POST /api/wallet/transfer
// Direct token distribution within authorized hierarchy (e.g. Admin -> Player)
walletRouter.post('/transfer', authenticateJWT, async (req: AuthenticatedRequest, res: Response) => {
  const sender = req.user!;
  if (sender.role === UserRole.PLAYER) {
    return res.status(403).json({ error: 'Players cannot execute direct outbound transfers' });
  }

  const parseResult = directTransferSchema.safeParse(req.body);
  if (!parseResult.success) {
    return res.status(400).json({ error: parseResult.error.issues[0]?.message || 'Validation error' });
  }

  const { recipientId, amount, note } = parseResult.data;
  const recipient = db.getUserById(recipientId);
  if (!recipient) {
    return res.status(404).json({ error: 'Recipient user not found' });
  }

  // Enforce hierarchy rules:
  // Owner can transfer to SuperAdmins
  // SuperAdmin can transfer to their own Admins
  // Admin can transfer to their own Players
  if (sender.role === UserRole.OWNER) {
    if (recipient.role !== UserRole.SUPER_ADMIN) {
      return res.status(403).json({ error: 'Owner can only transfer to Super Admins' });
    }
  } else if (sender.role === UserRole.SUPER_ADMIN) {
    if (recipient.role !== UserRole.ADMIN || recipient.parentId !== sender.id) {
      return res.status(403).json({ error: 'Super Admin can only transfer to Admins in their hierarchy' });
    }
  } else if (sender.role === UserRole.ADMIN) {
    if (recipient.role !== UserRole.PLAYER || recipient.parentId !== sender.id) {
      return res.status(403).json({ error: 'Admin can only transfer to Players in their hierarchy' });
    }
  }

  const senderWallet = sender.role === UserRole.OWNER ? db.getTreasuryWallet() : db.getWalletByUserId(sender.id);
  const targetWallet = db.getWalletByUserId(recipient.id);

  if (!senderWallet || !targetWallet) {
    return res.status(400).json({ error: 'Wallets not available' });
  }

  try {
    const headerKey = req.header('Idempotency-Key')?.trim();
    if (!headerKey) return res.status(400).json({ error: 'IDEMPOTENCY_KEY_REQUIRED' });
    const tx = await db.executeTransferAtomic({
      sourceWalletId: senderWallet.id,
      targetWalletId: targetWallet.id,
      amount,
      type:
        sender.role === UserRole.OWNER
          ? TransactionType.TREASURY_TO_ROLE
          : sender.role === UserRole.SUPER_ADMIN
          ? TransactionType.ROLE_TO_ROLE
          : TransactionType.ROLE_TO_PLAYER,
      idempotencyKey: headerKey || `TRANSFER_${sender.id}_${recipient.id}_${Date.now()}`,
      description: `Transfer from ${sender.username} to ${recipient.username}: ${note || ''}`,
      metadata: { senderId: sender.id, recipientId: recipient.id, note },
    });

    db.logAudit({
      actorId: sender.id,
      actorUsername: sender.username,
      actorRole: sender.role,
      action: 'DIRECT_TRANSFER',
      targetType: 'WALLET',
      targetId: targetWallet.id,
      details: { amount, recipientUsername: recipient.username, txId: tx.id },
    });

    return res.json({
      message: `Successfully transferred ${amount} tokens to ${recipient.username}`,
      transaction: tx,
      senderWallet: db.getWallet(senderWallet.id),
    });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

// POST /api/wallet/game-pool (OWNER only)
walletRouter.post('/game-pool', authenticateJWT, requireRole(UserRole.OWNER), async (req: AuthenticatedRequest, res: Response) => {
  const rawCode = String(req.body?.gameCode ?? 'aviator').trim().toLowerCase().replace(/_/g, '-');
  const amount = String(req.body?.amount ?? '').trim();
  if (!/^[1-9][0-9]{0,14}$/.test(amount)) {
    return res.status(400).json({ error: 'Amount must be a positive integer' });
  }
  const game = db.getGames().find((g) => g.code === rawCode);
  if (!game) {
    return res.status(400).json({ error: 'UNKNOWN_GAME' });
  }
  try {
    const headerKey = req.header('Idempotency-Key')?.trim();
    if (!headerKey) return res.status(400).json({ error: 'IDEMPOTENCY_KEY_REQUIRED' });
    const tx = await db.executeTransferAtomic({
      sourceWalletId: db.getTreasuryWallet().id,
      targetWalletId: game.poolWalletId,
      amount,
      type: TransactionType.POOL_ALLOCATION,
      idempotencyKey: headerKey || `POOL_ALLOC_${game.code}_${Date.now()}`,
      description: `Owner pool allocation to ${game.name}`,
      metadata: { gameId: game.id, gameCode: game.code, ownerId: req.user!.id },
    });
    const poolWallet = db.getWallet(game.poolWalletId);
    return res.json({
      transactionId: tx.id,
      poolBalance: poolWallet ? poolWallet.balance : '0',
      gameCode: game.code,
    });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});
