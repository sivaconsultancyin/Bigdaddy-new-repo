import { Router, Response } from 'express';
import { db } from '../db/storage';
import { authenticateJWT, AuthenticatedRequest } from '../middleware/auth.middleware';
import { createWithdrawalSchema, withdrawalDecisionSchema } from '../../../shared/src/schemas';
import { UserRole } from '../../../shared/src/types';

export const withdrawalRouter = Router();

// POST /api/withdrawals/create
// Player submits withdrawal with UPI number, UPI ID, or QR code image; tokens lock in Escrow
withdrawalRouter.post('/create', authenticateJWT, async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user!;
  if (user.role !== UserRole.PLAYER) {
    return res.status(403).json({ error: 'Only player accounts can submit withdrawal requests' });
  }

  const parseResult = createWithdrawalSchema.safeParse(req.body);
  if (!parseResult.success) {
    return res.status(400).json({ error: parseResult.error.issues[0]?.message || 'Validation error' });
  }

  const { amount, upiNumber, upiId, qrCodeImage, note } = parseResult.data;

  try {
    const request = await db.createWithdrawalRequest({
      requesterId: user.id,
      amount,
      upiNumber,
      upiId,
      qrCodeImage,
      note,
      idempotencyKey: req.header('Idempotency-Key')?.trim(),
    });

    db.logAudit({
      actorId: user.id,
      actorUsername: user.username,
      actorRole: user.role,
      action: 'WITHDRAWAL_REQUEST_CREATED',
      targetType: 'WITHDRAWAL_REQUEST',
      targetId: request.id,
      details: {
        amount,
        approverId: request.approverId,
        superAdminId: request.superAdminId,
        hasUpiNumber: Boolean(upiNumber),
        hasUpiId: Boolean(upiId),
        hasQrCode: Boolean(qrCodeImage),
      },
    });

    return res.status(201).json({
      message: 'Withdrawal request submitted to your Admin for approval.',
      request,
      wallet: db.getWalletByUserId(user.id),
    });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

// GET /api/withdrawals/list
withdrawalRouter.get('/list', authenticateJWT, (req: AuthenticatedRequest, res: Response) => {
  const requests = db.getAuthorizedWithdrawalRequests(req.user!.id);
  return res.json({ requests });
});

// POST /api/withdrawals/:id/approve
// Assigned Admin (or Owner) approves -> locked tokens transfer to Super Admin wallet
withdrawalRouter.post('/:id/approve', authenticateJWT, async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user!;
  if (user.role !== UserRole.ADMIN && user.role !== UserRole.OWNER) {
    return res.status(403).json({ error: 'Only the assigned Admin or Owner can approve withdrawals' });
  }

  const parseResult = withdrawalDecisionSchema.safeParse(req.body);
  const decisionNote = parseResult.success ? parseResult.data.decisionNote : undefined;

  try {
    const result = await db.approveWithdrawalRequest({
      requestId: req.params.id,
      approverId: user.id,
      decisionNote,
    });

    db.logAudit({
      actorId: user.id,
      actorUsername: user.username,
      actorRole: user.role,
      action: 'WITHDRAWAL_APPROVED_TO_SUPER_ADMIN',
      targetType: 'WITHDRAWAL_REQUEST',
      targetId: result.request.id,
      details: {
        amount: result.request.amount,
        requester: result.request.requesterUsername,
        superAdmin: result.request.superAdminUsername,
        txId: result.transaction.id,
      },
    });

    return res.json({
      message: `Withdrawal approved. ${result.request.amount} tokens transferred to Super Admin (${result.request.superAdminUsername}) wallet.`,
      request: result.request,
      transaction: result.transaction,
    });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});

// POST /api/withdrawals/:id/reject
// Assigned Admin (or Owner) rejects -> locked tokens refund back to Player wallet
withdrawalRouter.post('/:id/reject', authenticateJWT, async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user!;
  if (user.role !== UserRole.ADMIN && user.role !== UserRole.OWNER) {
    return res.status(403).json({ error: 'Only the assigned Admin or Owner can reject withdrawals' });
  }

  const parseResult = withdrawalDecisionSchema.safeParse(req.body);
  const decisionNote = parseResult.success ? parseResult.data.decisionNote : undefined;

  try {
    const result = await db.rejectWithdrawalRequest({
      requestId: req.params.id,
      approverId: user.id,
      decisionNote,
    });

    db.logAudit({
      actorId: user.id,
      actorUsername: user.username,
      actorRole: user.role,
      action: 'WITHDRAWAL_REJECTED_REFUNDED',
      targetType: 'WITHDRAWAL_REQUEST',
      targetId: result.request.id,
      details: {
        amount: result.request.amount,
        requester: result.request.requesterUsername,
        txId: result.transaction.id,
      },
    });

    return res.json({
      message: 'Withdrawal request rejected. Tokens refunded to player wallet.',
      request: result.request,
      transaction: result.transaction,
    });
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }
});
