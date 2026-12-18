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


export type CricketScoreSnapshot = {
  format:string; oversLimit:number; currentInnings:number; runs:number; wickets:number;
  legalBalls:number; target?:number|null; battingTeam:string; bowlingTeam:string;
  teamA:string; teamB:string;
};

/**
 * Score-only estimate for a live two-team match. It is a transparent heuristic,
 * not a guarantee or a feed of external results. Probability is always for Team A.
 */
export function calculateScoreDrivenWinProbability(score:CricketScoreSnapshot):number {
  const overs=Number(score.oversLimit), innings=Number(score.currentInnings);
  const runs=Number(score.runs), wickets=Number(score.wickets), balls=Number(score.legalBalls);
  if(!Number.isFinite(overs)||overs<=0||!Number.isInteger(innings)||![1,2].includes(innings)||
    !Number.isFinite(runs)||runs<0||!Number.isInteger(wickets)||wickets<0||wickets>10||
    !Number.isFinite(balls)||balls<0||balls>overs*6||!score.teamA||!score.teamB||
    !score.battingTeam||!score.bowlingTeam||score.battingTeam===score.bowlingTeam||
    ![score.teamA,score.teamB].includes(score.battingTeam)||![score.teamA,score.teamB].includes(score.bowlingTeam))
    throw new Error('INVALID_CRICKET_SCORE_SNAPSHOT');
  const isT20=overs<=20;
  const baseRunRate=isT20?8.15:5.35;
  const battingIsA=score.battingTeam===score.teamA;
  let battingProbability:number;
  if(innings===2){
    const target=Number(score.target);
    if(!Number.isFinite(target)||target<=0)throw new Error('CRICKET_TARGET_REQUIRED_FOR_SECOND_INNINGS');
    const needed=target-runs,remaining=Math.max(0,overs*6-balls);
    if(needed<=0)battingProbability=0.995;
    else if(remaining===0||wickets>=10)battingProbability=0.005;
    else {
      const remainingOvers=remaining/6;
      const requiredRate=needed/remainingOvers;
      const expectedWicketsLost=10*(balls/(overs*6))*0.55;
      const wicketDelta=expectedWicketsLost-wickets;
      const rateSignal=(baseRunRate-requiredRate)*0.42;
      const wicketSignal=wicketDelta*0.20;
      const resourceSignal=(remaining/(overs*6)-0.5)*0.12;
      const z=Math.max(-6,Math.min(6,rateSignal+wicketSignal+resourceSignal));
      battingProbability=1/(1+Math.exp(-z));
    }
  } else {
    if(balls===0){
      battingProbability=0.5;
    } else if(wickets>=10){
      const z=Math.max(-6,Math.min(6,(runs-baseRunRate*overs)/Math.max(18,overs*1.35)));
      battingProbability=1/(1+Math.exp(-z));
    } else {
    const ballsUsed=balls,oversUsed=ballsUsed/6;
    const currentRate=runs/oversUsed;
    const observedWeight=Math.min(0.72,balls/(overs*6)*1.15);
    const projectedRate=baseRunRate*(1-observedWeight)+currentRate*observedWeight;
    const wicketsRemaining=10-wickets;
    const resourceFactor=0.64+0.036*wicketsRemaining;
    const projectedTotal=runs+projectedRate*Math.max(0,overs-oversUsed)*resourceFactor;
    const par=baseRunRate*overs;
    const scale=Math.max(18,overs*1.35);
    const z=Math.max(-6,Math.min(6,(projectedTotal-par)/scale));
    battingProbability=1/(1+Math.exp(-z));
    }
  }
  const teamAProbability=battingIsA?battingProbability:1-battingProbability;
  return Math.max(0.005,Math.min(0.995,teamAProbability));
}

export function scoreDrivenFairOdds(probabilityA:number):{backA:number;backB:number} {
  if(!Number.isFinite(probabilityA)||probabilityA<=0||probabilityA>=1)throw new Error('INVALID_WIN_PROBABILITY');
  return {
    backA:Math.round((1/probabilityA+Number.EPSILON)*100)/100,
    backB:Math.round((1/(1-probabilityA)+Number.EPSILON)*100)/100,
  };
}
