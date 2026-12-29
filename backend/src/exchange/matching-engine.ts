export type ExchangeSide = 'BACK' | 'LAY';
export type ExchangeOrderStatus = 'OPEN' | 'PARTIAL' | 'FILLED' | 'CANCELLED' | 'EXPIRED';
export type ExchangeOrder = {
  id: string; marketId: string; userId: string; selection: string; side: ExchangeSide;
  /** Decimal odds stored as integer hundredths: 2.15 => 215. */
  oddsCents: number;
  /** Stake and reserve are integer paise. */
  stakePaise: number; remainingPaise: number; remainingReservePaise: number;
  sequence: number; createdAt: number; status: ExchangeOrderStatus;
  liquiditySource: 'PLAYER' | 'APPROVED_PROVIDER';
};
export type ExchangeMatch = {
  id: string; marketId: string; selection: string; backOrderId: string; layOrderId: string;
  backUserId: string; layUserId: string; oddsCents: number; stakePaise: number;
  layLiabilityPaise: number; layReserveReleasePaise: number; sequence: number;
};
export type OrderBookSnapshot = {
  marketId: string; selection: string; bestBackOddsCents: number | null; bestLayOddsCents: number | null;
  spreadOddsCents: number | null; matchedVolumePaise: number; openBackVolumePaise: number;
  openLayVolumePaise: number; sequence: number;
};

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const asSafeNumber = (value: bigint): number => {
  if (value < 0n || value > MAX_SAFE) throw new Error('EXCHANGE_AMOUNT_OUT_OF_RANGE');
  return Number(value);
};
const validPaise = (value: number): boolean => Number.isSafeInteger(value) && value > 0;
const validOdds = (value: number): boolean => Number.isSafeInteger(value) && value >= 101 && value <= 100_000;

export function layLiabilityPaise(stakePaise: number, oddsCents: number): number {
  if (!Number.isSafeInteger(stakePaise) || stakePaise < 0 || !validOdds(oddsCents)) throw new Error('INVALID_EXCHANGE_LIABILITY_INPUT');
  return asSafeNumber((BigInt(stakePaise) * BigInt(oddsCents - 100) + 99n) / 100n);
}
export function reserveForOrderPaise(side: ExchangeSide, stakePaise: number, oddsCents: number): number {
  if (side === 'BACK') {
    if (!Number.isSafeInteger(stakePaise) || stakePaise < 0) throw new Error('INVALID_EXCHANGE_STAKE');
    return stakePaise;
  }
  return layLiabilityPaise(stakePaise, oddsCents);
}
export function validateExchangeOrder(input: ExchangeOrder): void {
  if (!input.id || !input.marketId || !input.userId || !input.selection ||
      !['BACK','LAY'].includes(input.side) || !['PLAYER','APPROVED_PROVIDER'].includes(input.liquiditySource) ||
      !Number.isSafeInteger(input.sequence) || input.sequence < 1 || !Number.isFinite(input.createdAt) ||
      !validOdds(input.oddsCents) || !validPaise(input.stakePaise) ||
      !Number.isSafeInteger(input.remainingPaise) || input.remainingPaise < 0 || input.remainingPaise > input.stakePaise ||
      !Number.isSafeInteger(input.remainingReservePaise) || input.remainingReservePaise < 0 ||
      input.remainingReservePaise > reserveForOrderPaise(input.side,input.remainingPaise,input.oddsCents) ||
      !['OPEN','PARTIAL','FILLED','CANCELLED','EXPIRED'].includes(input.status)) throw new Error('INVALID_EXCHANGE_ORDER');
}
/** Back accepts odds at or above its minimum; Lay accepts odds at or below its maximum. */
function canCross(back: ExchangeOrder, lay: ExchangeOrder): boolean {
  return back.marketId===lay.marketId && back.selection===lay.selection && back.userId!==lay.userId &&
    back.oddsCents<=lay.oddsCents;
}
function byBackPriority(a: ExchangeOrder,b: ExchangeOrder): number { return a.oddsCents-b.oddsCents || a.sequence-b.sequence; }
function byLayPriority(a: ExchangeOrder,b: ExchangeOrder): number { return b.oddsCents-a.oddsCents || a.sequence-b.sequence; }

/** Deterministic price-time matching. The resting order sets the execution price. */
export function matchExchangeOrder(
  incoming: ExchangeOrder, restingOrders: ExchangeOrder[], nextSequence: number,
  createId: (sequence:number)=>string = sequence=>`match-${sequence}`,
): {incoming:ExchangeOrder;orders:ExchangeOrder[];matches:ExchangeMatch[];nextSequence:number} {
  validateExchangeOrder(incoming);
  if(!Number.isSafeInteger(nextSequence)||nextSequence<1)throw new Error('INVALID_EXCHANGE_SEQUENCE');
  let remaining=incoming.remainingPaise;
  let remainingReserve=incoming.remainingReservePaise;
  const candidates=restingOrders.filter(o=>(o.status==='OPEN'||o.status==='PARTIAL')&&o.marketId===incoming.marketId&&
    o.selection===incoming.selection&&o.side!==incoming.side)
    .sort(incoming.side==='BACK'?byLayPriority:byBackPriority);
  const changed:ExchangeOrder[]=[];
  const matches:ExchangeMatch[]=[];
  let sequence=nextSequence;
  const updatedIncoming={...incoming};
  for(const resting of candidates){
    if(remaining<=0)break;
    const back=incoming.side==='BACK'?updatedIncoming:resting;
    const lay=incoming.side==='LAY'?updatedIncoming:resting;
    if(!canCross(back,lay))continue;
    const fill=Math.min(remaining,resting.remainingPaise);
    if(fill<=0)continue;
    const executionOdds=resting.oddsCents;
    const layLiability=layLiabilityPaise(fill,executionOdds);
    const layRemainingBefore=incoming.side==='LAY'?remaining:resting.remainingPaise;
    const layReserveBefore=incoming.side==='LAY'?remainingReserve:resting.remainingReservePaise;
    const layResidualReserve=layLiabilityPaise(layRemainingBefore-fill,lay.oddsCents);
    // Preserve enough reserve for the unmatched remainder; skip unsafe tiny partial fills.
    const layLimitReserve=layReserveBefore-layResidualReserve;
    if(layLimitReserve<layLiability)continue;
    const layReserveRelease=layLimitReserve-layLiability;
    matches.push({
      id:createId(sequence),marketId:incoming.marketId,selection:incoming.selection,
      backOrderId:back.id,layOrderId:lay.id,backUserId:back.userId,layUserId:lay.userId,
      oddsCents:executionOdds,stakePaise:fill,layLiabilityPaise:layLiability,
      layReserveReleasePaise:layReserveRelease,sequence,
    });
    sequence+=1;
    remaining-=fill;
    const incomingReserveConsumed=incoming.side==='BACK'?fill:layLimitReserve;
    remainingReserve-=incomingReserveConsumed;
    const restingReserveConsumed=resting.side==='BACK'?fill:layLimitReserve;
    const updatedRestingRemaining=resting.remainingPaise-fill;
    const updatedRestingReserve=resting.remainingReservePaise-restingReserveConsumed;
    if(updatedRestingReserve<0)throw new Error('EXCHANGE_RESERVE_UNDERFLOW');
    changed.push({...resting,remainingPaise:updatedRestingRemaining,remainingReservePaise:updatedRestingReserve,
      status:updatedRestingRemaining===0?'FILLED':'PARTIAL'});
  }
  if(remainingReserve<0)throw new Error('EXCHANGE_RESERVE_UNDERFLOW');
  updatedIncoming.remainingPaise=remaining;
  updatedIncoming.remainingReservePaise=remainingReserve;
  updatedIncoming.status=remaining===0?'FILLED':remaining<incoming.stakePaise?'PARTIAL':'OPEN';
  return {incoming:updatedIncoming,orders:changed,matches,nextSequence:sequence};
}

export function cancelExchangeOrder(order:ExchangeOrder,actorUserId:string):{order:ExchangeOrder;releasedReservePaise:number}{
  if(order.userId!==actorUserId)throw new Error('EXCHANGE_ORDER_NOT_OWNED');
  if(order.status!=='OPEN'&&order.status!=='PARTIAL')throw new Error('EXCHANGE_ORDER_NOT_CANCELLABLE');
  return {order:{...order,status:'CANCELLED',remainingPaise:0,remainingReservePaise:0},
    releasedReservePaise:order.remainingReservePaise};
}
export function settleExchangeMatch(match:ExchangeMatch,winningSelection:string|'VOID'):
  {backPayoutPaise:number;layPayoutPaise:number;winner:'BACK'|'LAY'|'REFUND'}{
  if(!Number.isSafeInteger(match.stakePaise)||match.stakePaise<=0||
     !Number.isSafeInteger(match.layLiabilityPaise)||match.layLiabilityPaise<0)throw new Error('INVALID_EXCHANGE_MATCH');
  if(winningSelection==='VOID')return {backPayoutPaise:match.stakePaise,layPayoutPaise:match.layLiabilityPaise,winner:'REFUND'};
  const total=asSafeNumber(BigInt(match.stakePaise)+BigInt(match.layLiabilityPaise));
  return winningSelection===match.selection
    ?{backPayoutPaise:total,layPayoutPaise:0,winner:'BACK'}
    :{backPayoutPaise:0,layPayoutPaise:total,winner:'LAY'};
}
export function buildOrderBookSnapshot(
  marketId:string,selection:string,orders:ExchangeOrder[],matchedVolumePaise:number,sequence:number,
):OrderBookSnapshot{
  if(!marketId||!selection||!Number.isSafeInteger(matchedVolumePaise)||matchedVolumePaise<0||
     !Number.isSafeInteger(sequence)||sequence<0)throw new Error('INVALID_ORDER_BOOK_SNAPSHOT');
  const open=orders.filter(o=>o.marketId===marketId&&o.selection===selection&&
    (o.status==='OPEN'||o.status==='PARTIAL')&&o.remainingPaise>0);
  const backs=open.filter(o=>o.side==='BACK').sort(byBackPriority);
  const lays=open.filter(o=>o.side==='LAY').sort(byLayPriority);
  const bestBack=lays[0]?.oddsCents??null,bestLay=backs[0]?.oddsCents??null;
  return {marketId,selection,bestBackOddsCents:bestBack,bestLayOddsCents:bestLay,
    spreadOddsCents:bestBack===null||bestLay===null?null:bestLay-bestBack,matchedVolumePaise,
    openBackVolumePaise:backs.reduce((sum,o)=>asSafeNumber(BigInt(sum)+BigInt(o.remainingPaise)),0),
    openLayVolumePaise:lays.reduce((sum,o)=>asSafeNumber(BigInt(sum)+BigInt(o.remainingPaise)),0),sequence};
}
