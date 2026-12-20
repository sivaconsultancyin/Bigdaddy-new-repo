export type ExchangeSide = 'BACK' | 'LAY';
export type ExchangeOrderStatus = 'OPEN' | 'PARTIAL' | 'FILLED' | 'CANCELLED';
export type ExchangeOrder = {
  id: string;
  marketId: string;
  userId: string;
  selection: string;
  side: ExchangeSide;
  odds: number;
  stake: number;
  remainingStake: number;
  sequence: number;
  createdAt: number;
  status: ExchangeOrderStatus;
  liquiditySource: 'PLAYER' | 'APPROVED_PROVIDER';
};
export type ExchangeMatch = {
  id: string;
  marketId: string;
  selection: string;
  backOrderId: string;
  layOrderId: string;
  backUserId: string;
  layUserId: string;
  odds: number;
  stake: number;
  layLiability: number;
  sequence: number;
};
export type OrderBookSnapshot = {
  marketId: string;
  selection: string;
  bestBack: number | null;
  bestLay: number | null;
  spread: number | null;
  matchedVolume: number;
  openBackVolume: number;
  openLayVolume: number;
  sequence: number;
};

const cents = (value: number): number => Math.round((value + Number.EPSILON) * 100);
const money = (value: number): number => cents(value) / 100;
const validMoney = (value: number): boolean => Number.isFinite(value) && value > 0 && cents(value) > 0;
const validOdds = (value: number): boolean => Number.isFinite(value) && value >= 1.01 && value <= 1000 && cents(value) >= 101;

export function validateExchangeOrder(input: Omit<ExchangeOrder, 'remainingStake' | 'status'>): void {
  if (!input.id || !input.marketId || !input.userId || !input.selection ||
      !['BACK', 'LAY'].includes(input.side) || !['PLAYER', 'APPROVED_PROVIDER'].includes(input.liquiditySource) ||
      !Number.isSafeInteger(input.sequence) || input.sequence < 1 ||
      !Number.isFinite(input.createdAt) || !validOdds(input.odds) || !validMoney(input.stake)) {
    throw new Error('INVALID_EXCHANGE_ORDER');
  }
}

function liability(stake: number, odds: number): number {
  return Math.round(cents(stake) * (cents(odds) - 100) / 100) / 100;
}

function canCross(back: ExchangeOrder, lay: ExchangeOrder): boolean {
  return back.selection === lay.selection && back.marketId === lay.marketId &&
    back.userId !== lay.userId && cents(back.odds) >= cents(lay.odds);
}

function byBackPriority(a: ExchangeOrder, b: ExchangeOrder): number {
  return cents(b.odds) - cents(a.odds) || a.sequence - b.sequence;
}
function byLayPriority(a: ExchangeOrder, b: ExchangeOrder): number {
  return cents(a.odds) - cents(b.odds) || a.sequence - b.sequence;
}

/** Match a new order against the opposite book. Resting orders set the execution price. */
export function matchExchangeOrder(
  incoming: ExchangeOrder,
  restingOrders: ExchangeOrder[],
  nextSequence: number,
  createId: (sequence: number) => string = sequence => `match-${sequence}`,
): { incoming: ExchangeOrder; orders: ExchangeOrder[]; matches: ExchangeMatch[]; nextSequence: number } {
  validateExchangeOrder({
    id: incoming.id, marketId: incoming.marketId, userId: incoming.userId, selection: incoming.selection,
    side: incoming.side, odds: incoming.odds, stake: incoming.stake, sequence: incoming.sequence,
    createdAt: incoming.createdAt, liquiditySource: incoming.liquiditySource,
  });
  if (!Number.isSafeInteger(nextSequence) || nextSequence < 1) throw new Error('INVALID_EXCHANGE_SEQUENCE');
  let remaining = cents(incoming.remainingStake);
  if (!Number.isSafeInteger(remaining) || remaining < 0 || remaining > cents(incoming.stake)) throw new Error('INVALID_REMAINING_STAKE');
  const candidates = restingOrders
    .filter(order => order.status === 'OPEN' || order.status === 'PARTIAL')
    .filter(order => order.marketId === incoming.marketId && order.selection === incoming.selection && order.side !== incoming.side)
    .sort(incoming.side === 'BACK' ? byLayPriority : byBackPriority);
  const changed: ExchangeOrder[] = [];
  const matches: ExchangeMatch[] = [];
  let sequence = nextSequence;
  const updatedIncoming = { ...incoming };

  for (const resting of candidates) {
    if (remaining <= 0) break;
    const back = incoming.side === 'BACK' ? updatedIncoming : resting;
    const lay = incoming.side === 'LAY' ? updatedIncoming : resting;
    if (!canCross(back, lay)) continue;
    const restingRemaining = cents(resting.remainingStake);
    if (restingRemaining <= 0) continue;
    const fill = Math.min(remaining, restingRemaining);
    if (fill <= 0) continue;
    const executionOdds = resting.odds;
    const stake = fill / 100;
    matches.push({
      id: createId(sequence), marketId: incoming.marketId, selection: incoming.selection,
      backOrderId: back.id, layOrderId: lay.id, backUserId: back.userId, layUserId: lay.userId,
      odds: executionOdds, stake, layLiability: liability(stake, executionOdds), sequence,
    });
    sequence += 1;
    remaining -= fill;
    const updatedRestingRemaining = (restingRemaining - fill) / 100;
    changed.push({
      ...resting, remainingStake: updatedRestingRemaining,
      status: updatedRestingRemaining === 0 ? 'FILLED' : 'PARTIAL',
    });
  }

  updatedIncoming.remainingStake = remaining / 100;
  updatedIncoming.status = remaining === 0 ? 'FILLED' : remaining < cents(incoming.stake) ? 'PARTIAL' : 'OPEN';
  return { incoming: updatedIncoming, orders: changed, matches, nextSequence: sequence };
}

export function cancelExchangeOrder(order: ExchangeOrder, actorUserId: string): ExchangeOrder {
  if (order.userId !== actorUserId) throw new Error('EXCHANGE_ORDER_NOT_OWNED');
  if (!['OPEN', 'PARTIAL'].includes(order.status)) throw new Error('EXCHANGE_ORDER_NOT_CANCELLABLE');
  return { ...order, status: 'CANCELLED' };
}

export function buildOrderBookSnapshot(
  marketId: string, selection: string, orders: ExchangeOrder[], matchedVolume: number, sequence: number,
): OrderBookSnapshot {
  if (!marketId || !selection || !Number.isFinite(matchedVolume) || matchedVolume < 0 ||
      !Number.isSafeInteger(sequence) || sequence < 0) throw new Error('INVALID_ORDER_BOOK_SNAPSHOT');
  const open = orders.filter(order => order.marketId === marketId && order.selection === selection &&
    ['OPEN', 'PARTIAL'].includes(order.status) && order.remainingStake > 0);
  const backs = open.filter(order => order.side === 'BACK').sort(byBackPriority);
  const lays = open.filter(order => order.side === 'LAY').sort(byLayPriority);
  const bestBack = backs[0]?.odds ?? null;
  const bestLay = lays[0]?.odds ?? null;
  return {
    marketId, selection, bestBack, bestLay,
    spread: bestBack === null || bestLay === null ? null : money(bestLay - bestBack),
    matchedVolume: money(matchedVolume),
    openBackVolume: money(backs.reduce((sum, order) => sum + cents(order.remainingStake), 0) / 100),
    openLayVolume: money(lays.reduce((sum, order) => sum + cents(order.remainingStake), 0) / 100),
    sequence,
  };
}
