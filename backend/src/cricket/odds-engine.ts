export type StandardFairOdds = { backA:number; layA:number; backB:number; layB:number };
export type StandardEffectiveOdds = StandardFairOdds;
export type FancyFairOdds = { yes:number; no:number };
export type FancyEffectiveOdds = FancyFairOdds;

export const DEFAULT_MARKET_MARGIN_BPS = 250;
const MIN_ODDS = 1.01;
const MAX_ODDS = 1000;
const roundOdds = (value:number) => Math.round((value + Number.EPSILON) * 100) / 100;

function validateMargin(marginBps:number):void {
  if (!Number.isInteger(marginBps) || marginBps < 0 || marginBps > 1000) {
    throw new Error('INVALID_MARKET_MARGIN_BPS');
  }
}
function validateFairOdds(values:number[]):void {
  if (!values.every(value => Number.isFinite(value) && value >= MIN_ODDS && value <= MAX_ODDS)) {
    throw new Error('INVALID_FAIR_ODDS');
  }
}

/** Applies a disclosed proportional overround to a two-outcome fair market. */
export function applyTwoWayMargin(fairA:number, fairB:number, marginBps=DEFAULT_MARKET_MARGIN_BPS):[number,number] {
  validateMargin(marginBps);
  validateFairOdds([fairA,fairB]);
  const impliedA = 1 / fairA;
  const impliedB = 1 / fairB;
  const total = impliedA + impliedB;
  const overround = 1 + marginBps / 10_000;
  const effectiveA = roundOdds(1 / ((impliedA / total) * overround));
  const effectiveB = roundOdds(1 / ((impliedB / total) * overround));
  validateFairOdds([effectiveA,effectiveB]);
  return [effectiveA,effectiveB];
}

export function priceStandardMarket(fair:StandardFairOdds, marginBps=DEFAULT_MARKET_MARGIN_BPS):StandardEffectiveOdds {
  const [backA,backB] = applyTwoWayMargin(fair.backA,fair.backB,marginBps);
  validateFairOdds([fair.backA,fair.backB,fair.layA,fair.layB]);
  if (fair.layA < fair.backA || fair.layB < fair.backB) throw new Error('LAY_ODDS_BELOW_BACK_ODDS');
  const layA = roundOdds(backA + (fair.layA - fair.backA));
  const layB = roundOdds(backB + (fair.layB - fair.backB));
  validateFairOdds([layA,layB]);
  return {backA,layA,backB,layB};
}

export function priceFancyMarket(fair:FancyFairOdds, marginBps=DEFAULT_MARKET_MARGIN_BPS):FancyEffectiveOdds {
  const [yes,no] = applyTwoWayMargin(fair.yes,fair.no,marginBps);
  return {yes,no};
}
