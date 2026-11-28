import { Router, Response } from 'express';
import { rouletteEngine } from './roulette.engine';
import { authenticateJWT, AuthenticatedRequest } from '../../middleware/auth.middleware';
import { rouletteSpinSchema } from '../../../../shared/src/schemas';
import { UserRole } from '../../../../shared/src/types';
import { SYSTEM_WALLETS } from '../../../../shared/src/constants';
import { backendWalletService } from '../../services/wallet.service';
import { toPublicBets } from '../../services/public-bet.dto';

export const rouletteRouter = Router();

// GET /api/games/roulette/state
rouletteRouter.get('/state', async (req, res: Response) => {
  const poolWallet = await backendWalletService.getWallet(SYSTEM_WALLETS.ROULETTE_POOL);
  const authHeader = req.headers.authorization;
  let myBets: any[] = [];
  if (authHeader?.startsWith('Bearer ')) {
    const payload = await backendWalletService.verifySessionToken(authHeader.slice(7));
    if (payload?.id) {
      myBets = rouletteEngine.getCurrentRoundBets(payload.id);
    }
  }
  return res.json({
    game: 'roulette',
    name: 'European Roulette',
    status: rouletteEngine.isAvailable() ? 'ACTIVE' : 'UNAVAILABLE',
    minBet: '10',
    maxBet: '250000',
    poolBalance: poolWallet ? poolWallet.balance : '0',
    round: rouletteEngine.getPublicRoundState(),
    allBets: toPublicBets(rouletteEngine.getCurrentRoundBets()),
    myBets,
    history: rouletteEngine.getHistory(),
    serverTime: Date.now(),
  });
});

// POST /api/games/roulette/bet (PLAYER only)
rouletteRouter.post('/bet', authenticateJWT, async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user!;
  if (user.role !== UserRole.PLAYER) {
    return res.status(403).json({ error: 'Only Player accounts can place bets on casino games' });
  }

  const parseResult = rouletteSpinSchema.safeParse(req.body);
  if (!parseResult.success) {
    return res.status(400).json({ error: parseResult.error.issues[0]?.message || 'Validation error' });
  }

  try {
    const idempotencyKey = req.header('Idempotency-Key')?.trim();
    if (!idempotencyKey || idempotencyKey.length < 8 || idempotencyKey.length > 200) {
      return res.status(400).json({ error: 'A valid Idempotency-Key header is required' });
    }
    const result = await rouletteEngine.placeBet({
      userId: user.id,
      username: user.username,
      userRole: user.role,
      bets: parseResult.data.bets,
      idempotencyKey,
    });

    const poolWallet = await backendWalletService.getWallet(SYSTEM_WALLETS.ROULETTE_POOL);

    return res.json({
      ...result,
      round: rouletteEngine.getPublicRoundState(),
      poolBalance: poolWallet ? poolWallet.balance : '0',
    });
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Error placing roulette bet' });
  }
});

// POST /api/games/roulette/spin (Compatibility alias to /bet)
rouletteRouter.post('/spin', authenticateJWT, async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user!;
  if (user.role !== UserRole.PLAYER) {
    return res.status(403).json({ error: 'Only Player accounts can place bets on casino games' });
  }

  const parseResult = rouletteSpinSchema.safeParse(req.body);
  if (!parseResult.success) {
    return res.status(400).json({ error: parseResult.error.issues[0]?.message || 'Validation error' });
  }

  try {
    const idempotencyKey = req.header('Idempotency-Key')?.trim();
    if (!idempotencyKey || idempotencyKey.length < 8 || idempotencyKey.length > 200) {
      return res.status(400).json({ error: 'A valid Idempotency-Key header is required' });
    }
    const result = await rouletteEngine.placeBet({
      userId: user.id,
      username: user.username,
      userRole: user.role,
      bets: parseResult.data.bets,
      idempotencyKey,
    });

    const poolWallet = await backendWalletService.getWallet(SYSTEM_WALLETS.ROULETTE_POOL);

    return res.json({
      ...result,
      round: rouletteEngine.getPublicRoundState(),
      poolBalance: poolWallet ? poolWallet.balance : '0',
    });
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Error executing roulette bet' });
  }
});
