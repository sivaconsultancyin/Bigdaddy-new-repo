import { SYSTEM_WALLETS } from '../../../../shared/src/constants';
import { AviatorBet, BetStatus, TransactionType } from '../../../../shared/src/types';

type ExecuteAviatorTransfer = (params: {
  sourceWalletId: string;
  targetWalletId: string;
  amount: string;
  type: TransactionType;
  idempotencyKey: string;
  description: string;
  metadata?: Record<string, any>;
}) => Promise<unknown>;

export async function settleAviatorLossBet(params: {
  bet: AviatorBet;
  roundId: string;
  roundNumber: number;
  crashMultiplier: number;
  executeTransfer: ExecuteAviatorTransfer;
}): Promise<void> {
  const { bet, roundId, roundNumber, crashMultiplier, executeTransfer } = params;
  if (bet.status !== BetStatus.PENDING) return;

  // The idempotency key is stable across retries. The bet is only marked LOST
  // after the durable wallet transaction has committed successfully.
  await executeTransfer({
    sourceWalletId: SYSTEM_WALLETS.BET_ESCROW,
    targetWalletId: SYSTEM_WALLETS.AVIATOR_POOL,
    amount: bet.betAmount,
    type: TransactionType.BET_LOSS_TREASURY,
    idempotencyKey: `AVIATOR_LOSS_${bet.id}`,
    description: `Aviator Round #${roundNumber} Crash Loss`,
    metadata: {
      roundId,
      betId: bet.id,
      crashMultiplier,
      aviator_bet_update: { id: bet.id, status: BetStatus.LOST, win_amount: '0' },
    },
  });

  bet.status = BetStatus.LOST;
  bet.winAmount = '0';
}
