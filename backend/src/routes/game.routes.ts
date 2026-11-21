import { Router, Response } from 'express';
import { db } from '../db/storage';
import { authenticateJWT, requireRole, AuthenticatedRequest } from '../middleware/auth.middleware';
import { allocatePoolSchema } from '../../../shared/src/schemas';
import { TransactionType, UserRole } from '../../../shared/src/types';
import { GAMES_CATALOG, SYSTEM_WALLETS } from '../../../shared/src/constants';
import { BACKEND_GAME_MODULES } from '../games';
import { backendWalletBridge } from '../services/supabaseBridge';

export const gameRouter = Router();

// GET /api/games/list
gameRouter.get('/list', async (_req, res: Response) => {
  const games = await backendWalletBridge.getGamesWithPoolBalances();
  return res.json({ games });
});

// GET /api/games/engines
gameRouter.get('/engines', async (_req, res: Response) => {
  const games = await backendWalletBridge.getGamesWithPoolBalances();
  const byCode = new Map(games.map((g) => [g.code, g]));
  return res.json({
    runningInBackend: true,
    supabaseWalletConnected: backendWalletBridge.isSupabaseConnected,
    serverTime: new Date().toISOString(),
    engines: BACKEND_GAME_MODULES.map((mod) =>
      mod.getEngineStatus(byCode.get(mod.code)?.poolBalance ?? '0')
    ),
  });
});

// POST /api/games/allocate-pool (OWNER only)
// Allocates tokens directly from Owner Treasury to dedicated Game Pool
gameRouter.post(
  '/allocate-pool',
  authenticateJWT,
  requireRole(UserRole.OWNER),
  async (req: AuthenticatedRequest, res: Response) => {
    const parseResult = allocatePoolSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({ error: parseResult.error.issues[0]?.message || 'Validation error' });
    }

    const { gameId, amount } = parseResult.data;
    const gameCatalogEntry = GAMES_CATALOG.find((g) => g.id === gameId);
    if (!gameCatalogEntry) {
      return res.status(404).json({ error: 'Game not found' });
    }

    try {
      const idempotencyKey =
        req.header('Idempotency-Key')?.trim() || `POOL_ALLOC_${gameId}_${Date.now()}`;
      const tx = await backendWalletBridge.executeTransfer({
        sourceWalletId: SYSTEM_WALLETS.TREASURY,
        targetWalletId: gameCatalogEntry.poolWalletId,
        amount,
        type: TransactionType.POOL_ALLOCATION,
        idempotencyKey,
        description: `Owner pool allocation to ${gameCatalogEntry.name}`,
        metadata: { gameId, gameCode: gameCatalogEntry.code, ownerId: req.user!.id },
      });

      db.logAudit({
        actorId: req.user!.id,
        actorUsername: req.user!.username,
        actorRole: UserRole.OWNER,
        action: 'GAME_POOL_ALLOCATION',
        targetType: 'GAME_POOL',
        targetId: gameId,
        details: { amount, txId: tx.id },
      });

      return res.json({
        message: `Successfully allocated ${amount} tokens to game pool`,
        transaction: tx,
        games: await backendWalletBridge.getGamesWithPoolBalances(),
      });
    } catch (err: any) {
      return res.status(400).json({ error: err.message });
    }
  }
);

// POST /api/games/:gameCode/activate (OWNER only)
gameRouter.post(
  '/:gameCode/activate',
  authenticateJWT,
  requireRole(UserRole.OWNER),
  async (req: AuthenticatedRequest, res: Response) => {
    const rawCode = String(req.params.gameCode || '').trim().toLowerCase().replace(/_/g, '-');
    const games = await backendWalletBridge.getGamesWithPoolBalances();
    const game = games.find((g) => g.code === rawCode);
    if (!game) {
      return res.status(404).json({ error: 'Game not found' });
    }
    return res.json({
      status: game.status,
      poolBalance: game.poolBalance,
      gameCode: game.code,
    });
  }
);
