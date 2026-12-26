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

export function validateCricketScoreSnapshot(score:CricketScoreSnapshot):void {
  const overs=Number(score.oversLimit), innings=Number(score.currentInnings);
  const runs=Number(score.runs), wickets=Number(score.wickets), balls=Number(score.legalBalls);
  if(!Number.isFinite(overs)||overs<=0||!Number.isInteger(innings)||![1,2].includes(innings)||
    !Number.isFinite(runs)||runs<0||!Number.isInteger(wickets)||wickets<0||wickets>10||
    !Number.isFinite(balls)||balls<0||balls>overs*6||!score.teamA||!score.teamB||score.teamA===score.teamB||
    !score.battingTeam||!score.bowlingTeam||score.battingTeam===score.bowlingTeam||
    ![score.teamA,score.teamB].includes(score.battingTeam)||![score.teamA,score.teamB].includes(score.bowlingTeam))
    throw new Error('INVALID_CRICKET_SCORE_SNAPSHOT');
  if(innings===2&&(!Number.isInteger(Number(score.target))||Number(score.target)<=0))
    throw new Error('CRICKET_TARGET_REQUIRED_FOR_SECOND_INNINGS');
}

/** Transparent score-based fallback used when provider probability is absent. */
export function calculateScoreDrivenWinProbability(score:CricketScoreSnapshot):number {
  validateCricketScoreSnapshot(score);
  const overs=Number(score.oversLimit), innings=Number(score.currentInnings);
  const runs=Number(score.runs), wickets=Number(score.wickets), balls=Number(score.legalBalls);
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



export type CricketLiquidityQuote = { selection:string; odds:number|string; remaining_stake:number|string };

/** Build a fair probability from real, open order-book liquidity on both outcomes. */
export function calculateLiquidityFairProbability(
  quotes:CricketLiquidityQuote[], selectionA='A', selectionB='B',
):number|null {
  const weighted=(selection:string):number|null=>{
    let implied=0,volume=0;
    for(const quote of quotes||[]){
      if(String(quote.selection)!==selection)continue;
      const odds=Number(quote.odds),stake=Number(quote.remaining_stake);
      if(!Number.isFinite(odds)||odds<1.01||odds>1000||!Number.isFinite(stake)||stake<=0)continue;
      implied+=(1/odds)*stake;volume+=stake;
    }
    return volume>0?implied/volume:null;
  };
  const a=weighted(selectionA),b=weighted(selectionB);
  if(a===null||b===null||a<=0||b<=0)return null;
  const probability=a/(a+b);
  return Number.isFinite(probability)&&probability>0&&probability<1?probability:null;
}

/** Keep both outcomes inside the exchange's supported odds range after margin. */
export function normalizeWinProbabilityForOdds(probabilityA:number, marginBps=DEFAULT_MARKET_MARGIN_BPS):number {
  validateMargin(marginBps);
  if(!Number.isFinite(probabilityA)||probabilityA<=0||probabilityA>=1)throw new Error('INVALID_WIN_PROBABILITY');
  const overround=1+marginBps/10_000;
  // Leave a one-basis-point safety buffer so two-decimal rounding cannot
  // push a heavily-favoured outcome below the minimum executable odds.
  const maxProbability=1/(MIN_ODDS*overround)-0.0001;
  const minProbability=1-maxProbability;
  return Math.max(minProbability,Math.min(maxProbability,probabilityA));
}



export type CricketOddsProbabilitySource = 'LIQUIDITY' | 'PROVIDER_PROBABILITY' | 'SCORE_MODEL' | 'OPENING_MARKET';

/** Select only evidence-backed probabilities; seed a neutral opening price once when a live match has no prior quote. */
export function selectCricketOddsProbability(input: {
  liquidityProbability: number | null;
  providerProbability: number | null;
  scoreProbability: number | null;
  hasExistingOdds: boolean;
}): { probabilityA: number | null; source: CricketOddsProbabilitySource | null } {
  const candidates: Array<[number | null, CricketOddsProbabilitySource]> = [
    [input.liquidityProbability, 'LIQUIDITY'],
    [input.providerProbability, 'PROVIDER_PROBABILITY'],
    [input.scoreProbability, 'SCORE_MODEL'],
  ];
  for (const [probabilityA, source] of candidates) {
    if (probabilityA !== null && Number.isFinite(probabilityA) && probabilityA > 0 && probabilityA < 1) {
      return { probabilityA, source };
    }
  }
  if (!input.hasExistingOdds) return { probabilityA: 0.5, source: 'OPENING_MARKET' };
  return { probabilityA: null, source: null };
}

export function scoreDrivenFairOdds(probabilityA:number):{backA:number;backB:number} {
  if(!Number.isFinite(probabilityA)||probabilityA<=0||probabilityA>=1)throw new Error('INVALID_WIN_PROBABILITY');
  return {
    backA:Math.round((1/probabilityA+Number.EPSILON)*100)/100,
    backB:Math.round((1/(1-probabilityA)+Number.EPSILON)*100)/100,
  };
}


/** Normalize provider team codes and display names before comparing score snapshots. */
export function normalizeCricketTeamName(value: unknown): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const key = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const aliases: Record<string, string> = {
    BANW:'Bangladesh Women', BDW:'Bangladesh Women', NZW:'New Zealand Women',
    INDW:'India Women', AUSW:'Australia Women', ENGW:'England Women',
    RSAW:'South Africa Women', SAW:'South Africa Women', PAKW:'Pakistan Women',
    SLW:'Sri Lanka Women', WIW:'West Indies Women', IREW:'Ireland Women',
    ZIMW:'Zimbabwe Women', AFGW:'Afghanistan Women',
    IND:'India', AUS:'Australia', ENG:'England', NZ:'New Zealand',
    BAN:'Bangladesh', PAK:'Pakistan', SA:'South Africa', RSA:'South Africa',
    SL:'Sri Lanka', WI:'West Indies', IRE:'Ireland', ZIM:'Zimbabwe',
    AFG:'Afghanistan', NED:'Netherlands', SCO:'Scotland', UAE:'United Arab Emirates',
    USA:'United States', NEP:'Nepal', OMAN:'Oman',
    THAI:'Thailand', PHI:'Philippines', UZ:'Uzbekistan', UZB:'Uzbekistan',
    ADS:'Adelaide Strikers', SYT:'Sydney Thunder', RCBNG:'Real Challengers Bengaluru', PGF:'Punjab Golden Fighters',
    MLS:'Melbourne Stars',
    BRH:'Brisbane Heat', MLR:'Melbourne Renegades', SS:'Sydney Sixers',
    PS:'Perth Scorchers', HH:'Hobart Hurricanes', RCB:'Royal Challengers Bengaluru',
  };
  return aliases[key] || raw;
}

/** Provider probability can be a scalar fraction or a team1/team2 percentage object. */
export function parseProviderTeamAWinProbability(value: unknown, teamA?: string, teamB?: string): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 0 && value < 1 ? value : null;
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 && parsed < 1 ? parsed : null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const probabilities = record.probabilities && typeof record.probabilities === 'object' && !Array.isArray(record.probabilities)
    ? record.probabilities as Record<string, unknown> : {};
  const first = Number(probabilities[teamA || ''] ?? probabilities.team1 ?? probabilities.team_a ?? record.team1 ?? record.team_a ?? record.a);
  const second = Number(probabilities[teamB || ''] ?? probabilities.team2 ?? probabilities.team_b ?? record.team2 ?? record.team_b ?? record.b);
  if (!Number.isFinite(first) || !Number.isFinite(second) || first < 0 || second < 0 || first + second <= 0) return null;
  const probability = first / (first + second);
  return probability > 0 && probability < 1 ? probability : null;
}

/** Derive a chase target from the prior innings when the provider omits target at top level. */
export function deriveCricketChaseTarget(
  score: { target?: unknown; firstInningsRuns?: unknown; first_innings_runs?: unknown; inningsScores?: unknown; innings_scores?: unknown },
  currentInnings: number,
): number | null {
  const direct = Number(score.target);
  if (Number.isInteger(direct) && direct > 0) return direct;
  if (currentInnings !== 2) return null;
  // The live provider may return only the active innings. The cache captures
  // the previous innings total when it observes the 1 -> 2 transition.
  const cachedFirstInningsRuns = Number(score.firstInningsRuns ?? score.first_innings_runs);
  if (Number.isInteger(cachedFirstInningsRuns) && cachedFirstInningsRuns >= 0) return cachedFirstInningsRuns + 1;
  const innings = Array.isArray(score.inningsScores) ? score.inningsScores
    : Array.isArray(score.innings_scores) ? score.innings_scores : [];
  const previous = innings.find((item: any) => Number(item?.innings_number ?? item?.inningsNumber ?? item?.innings) === 1);
  const runs = Number(previous?.runs ?? previous?.total_runs);
  return Number.isInteger(runs) && runs >= 0 ? runs + 1 : null;
}
