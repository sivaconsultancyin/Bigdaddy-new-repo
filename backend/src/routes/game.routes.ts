import { Router, Response } from 'express';
import { createHash } from 'node:crypto';
import { db } from '../db/storage';
import { postgresStore } from '../db/postgres';
import { authenticateJWT, requireRole, AuthenticatedRequest } from '../middleware/auth.middleware';
import { allocatePoolSchema } from '../../../shared/src/schemas';
import { TransactionType, UserRole } from '../../../shared/src/types';
import { GAMES_CATALOG, SYSTEM_WALLETS } from '../../../shared/src/constants';
import { BACKEND_GAME_MODULES } from '../games';
import { backendWalletService } from '../services/wallet.service';
import { aviatorEngine } from '../games/aviator/aviator.engine';

export const gameRouter = Router();

// GET /api/games/list
gameRouter.get('/list', async (_req, res: Response) => {
  const games = await backendWalletService.getGamesWithPoolBalances();
  return res.json({ games });
});

// GET /api/games/engines
gameRouter.get('/engines', async (_req, res: Response) => {
  const games = await backendWalletService.getGamesWithPoolBalances();
  const byCode = new Map(games.map((g) => [g.code, g]));
  return res.json({
    runningInBackend: true,
    serverTime: new Date().toISOString(),
    engines: BACKEND_GAME_MODULES.map((mod) =>
      mod.getEngineStatus(byCode.get(mod.code)?.poolBalance ?? '0')
    ),
  });
});

// OWNER-only Aviator algorithm configuration. A config change only applies to the next round.
gameRouter.get(
  '/aviator/engine-config',
  authenticateJWT,
  requireRole(UserRole.OWNER),
  async (_req: AuthenticatedRequest, res: Response) => {
    try {
      const config = await postgresStore.getAviatorEngineConfig();
      return res.json({ config, currentRoundAlgorithm: aviatorEngine.getEngineAlgorithmVersion() });
    } catch (err: any) {
      return res.status(503).json({ error: err.message || 'AVIATOR_ENGINE_CONFIG_UNAVAILABLE' });
    }
  }
);

gameRouter.post(
  '/aviator/engine-config',
  authenticateJWT,
  requireRole(UserRole.OWNER),
  async (req: AuthenticatedRequest, res: Response) => {
    const activeEngine = String(req.body?.activeEngine || '');
    if (!['HMAC_V1', 'RANGE_70_20_10_V1', 'NONE'].includes(activeEngine)) {
      return res.status(400).json({ error: 'INVALID_AVIATOR_ENGINE' });
    }
    try {
      const config = await postgresStore.setAviatorEngineConfig(
        activeEngine as 'HMAC_V1' | 'RANGE_70_20_10_V1' | 'NONE',
        req.user!.id,
        req.user!.username
      );
      await aviatorEngine.resumeIfStopped();
      return res.json({
        message: 'Aviator engine selection saved. It applies to the next round.',
        config,
        currentRoundAlgorithm: aviatorEngine.getEngineAlgorithmVersion(),
      });
    } catch (err: any) {
      return res.status(503).json({ error: err.message || 'AVIATOR_ENGINE_SWITCH_FAILED' });
    }
  }
);

// GET /api/games/player-history/:gameCode (PLAYER only)
// Kept separate from /api/games/aviator/history, which serves public round multipliers.
gameRouter.get(
  '/player-history/:gameCode',
  authenticateJWT,
  requireRole(UserRole.PLAYER),
  async (req: AuthenticatedRequest, res: Response) => {
    const gameCode = String(req.params.gameCode || '').trim().toLowerCase().replace(/_/g, '-');
    if (!['aviator', 'roulette', 'dice', 'dragon-tiger', 'andar-bahar'].includes(gameCode)) {
      return res.status(404).json({ error: 'GAME_HISTORY_NOT_FOUND' });
    }
    // Aviator bets live in aviator_bets and do not depend on the games catalog lookup.
    // Resolve a game row only for games stored in the shared game_bets table.
    const game = gameCode === 'aviator' ? null : db.getGames().find((item) => item.code === gameCode);
    if (gameCode !== 'aviator' && !game) {
      return res.status(404).json({ error: 'GAME_HISTORY_NOT_FOUND' });
    }
    const rawLimit = Number(req.query.limit ?? 100);
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 200) : 100;
    const userIdFingerprint = createHash('sha256').update(req.user!.id).digest('hex').slice(0, 12);
    const transport = postgresStore.getTransportMode();
    console.info('[game-history-diagnostic] request', JSON.stringify({
      gameCode,
      userIdFingerprint,
      transport,
      storageReady: postgresStore.isReady(),
      limit,
      requestId: req.header('x-request-id') || null,
    }));
    try {
      const entries = await postgresStore.fetchPlayerGameHistory(req.user!.id, game?.id ?? '', gameCode, limit, req.user!.username);
      console.info('[game-history-diagnostic] result', JSON.stringify({
        gameCode,
        userIdFingerprint,
        transport,
        entryCount: entries.length,
      }));
      return res.json({ gameCode, entries });
    } catch (err: any) {
      console.error('[game-history-diagnostic] failure', JSON.stringify({
        gameCode,
        userIdFingerprint,
        transport,
        errorCode: String(err?.code || err?.message || 'UNKNOWN').slice(0, 120),
      }));
      console.error('[game-history] Failed to load player history:', err);
      return res.status(503).json({ error: 'GAME_HISTORY_TEMPORARILY_UNAVAILABLE' });
    }
  }
);

// GET /api/games/leaderboard (PLAYER only)
gameRouter.get(
  '/leaderboard',
  authenticateJWT,
  requireRole(UserRole.PLAYER),
  async (req: AuthenticatedRequest, res: Response) => {
    const rawLimit = Number(req.query.limit ?? 10);
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 10) : 10;
    const leaderboard = await db.getGlobalPlayerLeaderboardAsync(req.user!.id, limit);
    return res.json(leaderboard);
  }
);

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
      const idempotencyKey = req.header('Idempotency-Key')?.trim();
      if (!idempotencyKey) {
        return res.status(400).json({ error: 'IDEMPOTENCY_KEY_REQUIRED' });
      }
      const tx = await backendWalletService.executeTransfer({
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
        games: await backendWalletService.getGamesWithPoolBalances(),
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
    const games = await backendWalletService.getGamesWithPoolBalances();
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
