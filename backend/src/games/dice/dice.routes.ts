import { Router, Response } from 'express';
import crypto from 'crypto';
import { authenticateJWT, AuthenticatedRequest } from '../../middleware/auth.middleware';
import { UserRole } from '../../../../shared/src/types';
import { SYSTEM_WALLETS } from '../../../../shared/src/constants';
import { backendWalletService } from '../../services/wallet.service';
import { diceEngine } from './dice.engine';
import { toPlayerBets, toPublicBets } from '../../services/public-bet.dto';

export const diceRouter = Router();

// GET /api/games/dice/state
diceRouter.get('/state', async (req, res: Response) => {
  const poolWallet = await backendWalletService.getWallet(SYSTEM_WALLETS.DICE_POOL);
  const authHeader = req.headers.authorization;
  let myBets: any[] = [];
  if (authHeader?.startsWith('Bearer ')) {
    const payload = await backendWalletService.verifySessionToken(authHeader.slice(7));
    if (payload?.id) {
      myBets = toPlayerBets(diceEngine.getCurrentRoundBets(), payload.id);;
    }
  }

  return res.json({
    game: 'dice',
    name: 'Lucky 10 Provably Fair Dice',
    status: 'ACTIVE',
    minBet: '10',
    maxBet: '100000',
    poolBalance: poolWallet ? poolWallet.balance : '0',
    round: diceEngine.getPublicRoundState(),
    allBets: toPublicBets(diceEngine.getCurrentRoundBets()),
    myBets,
    history: diceEngine.getHistory(),
    serverSeedHash: diceEngine.getServerSeedHash(),
    serverTime: Date.now(),
  });
});

// POST /api/games/dice/bet (Multiplayer continuous synchronized round bets)
diceRouter.post('/bet', authenticateJWT, async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user!;
  if (user.role !== UserRole.PLAYER) {
    return res.status(403).json({ error: 'Only Player accounts can place bets' });
  }

  const { bets } = req.body;
  if (!Array.isArray(bets) || bets.length === 0) {
    return res.status(400).json({ error: 'Please provide at least one bet' });
  }

  try {
    const idempotencyKey = req.header('Idempotency-Key')?.trim() || undefined;
    const result = await diceEngine.placeBet({
      userId: user.id,
      username: user.username,
      userRole: user.role,
      bets,
      idempotencyKey,
    });

    const poolWallet = await backendWalletService.getWallet(SYSTEM_WALLETS.DICE_POOL);

    return res.json({
      ...result,
      round: diceEngine.getPublicRoundState(),
      poolBalance: poolWallet ? poolWallet.balance : '0',
    });
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Error placing bet' });
  }
});

// POST /api/games/dice/roll (Alias for compatibility with single player bets)
diceRouter.post('/roll', authenticateJWT, async (req: AuthenticatedRequest, res: Response) => {
  const user = req.user!;
  if (user.role !== UserRole.PLAYER) {
    return res.status(403).json({ error: 'Only Player accounts can play Dice' });
  }

  const { bets } = req.body;
  if (!Array.isArray(bets) || bets.length === 0) {
    return res.status(400).json({ error: 'Please select at least one number from 1 to 10' });
  }

  try {
    const idempotencyKey = req.header('Idempotency-Key')?.trim() || undefined;
    const result = await diceEngine.placeBet({
      userId: user.id,
      username: user.username,
      userRole: user.role,
      bets,
      idempotencyKey,
    });

    const poolWallet = await backendWalletService.getWallet(SYSTEM_WALLETS.DICE_POOL);

    return res.json({
      ...result,
      round: diceEngine.getPublicRoundState(),
      poolBalance: poolWallet ? poolWallet.balance : '0',
    });
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Error placing bet' });
  }
});

// POST /api/games/dice/verify (Independent Provably Fair Verification)
diceRouter.post('/verify', (req, res: Response) => {
  const serverSeed = typeof req.body?.serverSeed === 'string' ? req.body.serverSeed : '';
  if (!serverSeed || serverSeed.length > 1024) {
    return res.status(400).json({ error: 'INVALID_VERIFICATION_PARAMETERS' });
  }

  const hash = crypto.createHmac('sha256', serverSeed).update('dice').digest('hex');
  const calculatedRoll = Number(BigInt('0x' + hash.slice(0, 13)) % 10n) + 1;
  const serverSeedHash = crypto.createHash('sha256').update(serverSeed).digest('hex');

  return res.json({ serverSeedHash, calculatedRoll });
});
