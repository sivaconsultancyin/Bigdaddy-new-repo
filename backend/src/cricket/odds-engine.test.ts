import assert from 'node:assert/strict';
import {test} from 'node:test';
import {applyTwoWayMargin,calculateLiquidityFairProbability,priceFancyMarket,priceStandardMarket} from './odds-engine';

test('default margin applies a proportional overround to a balanced market',()=>{
 const [a,b]=applyTwoWayMargin(2,2);
 assert.equal(a,1.95); assert.equal(b,1.95);
 assert.ok((1/a+1/b)>1.02);
});

test('fair probabilities are normalized before applying margin',()=>{
 const [a,b]=applyTwoWayMargin(1.5,3,250);
 assert.equal(a,1.46); assert.equal(b,2.93);
});

test('standard market prices Back and Lay books independently',()=>{
 const result=priceStandardMarket({backA:2,backB:2,layA:2.04,layB:2.04});
 assert.deepEqual(result,{backA:1.95,layA:1.99,backB:1.95,layB:1.99});
});

test('Fancy YES/NO receives the same margin engine',()=>{
 assert.deepEqual(priceFancyMarket({yes:2,no:2}),{yes:1.95,no:1.95});
});

test('invalid odds and margins are rejected',()=>{
 assert.throws(()=>applyTwoWayMargin(1,2),/INVALID_FAIR_ODDS/);
 assert.throws(()=>applyTwoWayMargin(2,2,1001),/INVALID_MARKET_MARGIN_BPS/);
 assert.throws(()=>priceStandardMarket({backA:2,backB:2,layA:1.5,layB:2}),/LAY_ODDS_BELOW_BACK_ODDS/);
});

import {calculateScoreDrivenWinProbability,scoreDrivenFairOdds,validateCricketScoreSnapshot} from './odds-engine';

const baseScore={format:'T20',oversLimit:20,currentInnings:2,runs:140,wickets:4,legalBalls:90,target:181,battingTeam:'Team A',bowlingTeam:'Team B',teamA:'Team A',teamB:'Team B'};

test('validates score snapshots independently of the probability source',()=>{
 assert.doesNotThrow(()=>validateCricketScoreSnapshot(baseScore));
 assert.throws(()=>validateCricketScoreSnapshot({...baseScore,target:null}),/CRICKET_TARGET_REQUIRED_FOR_SECOND_INNINGS/);
 assert.throws(()=>validateCricketScoreSnapshot({...baseScore,runs:NaN}),/INVALID_CRICKET_SCORE_SNAPSHOT/);
});

test('chasing side probability rises when score improves at the same match state',()=>{
 const behind=calculateScoreDrivenWinProbability({...baseScore,runs:100});
 const ahead=calculateScoreDrivenWinProbability({...baseScore,runs:160});
 assert.ok(ahead>behind);
});

test('chasing side probability falls when wickets are lost',()=>{
 const safe=calculateScoreDrivenWinProbability({...baseScore,wickets:2});
 const damaged=calculateScoreDrivenWinProbability({...baseScore,wickets:8});
 assert.ok(safe>damaged);
});

test('probability is assigned to the correct team when batting side is Team B',()=>{
 const pA=calculateScoreDrivenWinProbability({...baseScore,runs:170,battingTeam:'Team B',bowlingTeam:'Team A'});
 assert.ok(pA<0.5);
});

test('first innings estimate moves with projected score and validates score snapshot',()=>{
 const low=calculateScoreDrivenWinProbability({...baseScore,currentInnings:1,target:null,runs:35,legalBalls:60});
 const high=calculateScoreDrivenWinProbability({...baseScore,currentInnings:1,target:null,runs:100,legalBalls:60});
 assert.ok(high>low);
 assert.throws(()=>calculateScoreDrivenWinProbability({...baseScore,currentInnings:2,target:null}),/CRICKET_TARGET_REQUIRED/);
});

test('score probabilities become reciprocal fair odds',()=>{
 assert.deepEqual(scoreDrivenFairOdds(0.8),{backA:1.25,backB:5});
});


import { deriveCricketChaseTarget, normalizeCricketTeamName, parseProviderTeamAWinProbability } from './odds-engine';

test('provider win probability percentages are normalized for Team A',()=>{
 assert.equal(parseProviderTeamAWinProbability({team1:3,team2:97,drawTiePercent:0}),0.03);
 assert.equal(parseProviderTeamAWinProbability({team1:72,team2:28}),0.72);
 assert.equal(parseProviderTeamAWinProbability(0.63),0.63);
 assert.equal(parseProviderTeamAWinProbability({team1:0,team2:0}),null);
});

test('provider team codes normalize to scorecard team names',()=>{
 assert.equal(normalizeCricketTeamName('RSAW'),'South Africa Women');
 assert.equal(normalizeCricketTeamName('INDW'),'India Women');
 assert.equal(normalizeCricketTeamName('THAI'),'Thailand');
 assert.equal(normalizeCricketTeamName('Philippines'),'Philippines');
});

test('second innings target is recovered from the first innings score',()=>{
 assert.equal(deriveCricketChaseTarget({inningsScores:[{innings_number:1,runs:378},{innings_number:2,runs:73}]},2),379);
 assert.equal(deriveCricketChaseTarget({target:151,inningsScores:[]},2),151);
 assert.equal(deriveCricketChaseTarget({firstInningsRuns:188,inningsScores:[]},2),189);
 assert.equal(deriveCricketChaseTarget({first_innings_runs:0,inningsScores:[]},2),1);
 assert.equal(deriveCricketChaseTarget({inningsScores:[{innings_number:1,runs:150}]},1),null);
});


test('normalizes Uzbekistan provider short codes before score snapshot validation',()=>{
 assert.equal(normalizeCricketTeamName('UZ'),'Uzbekistan');
 assert.equal(normalizeCricketTeamName('UZB'),'Uzbekistan');
});

test('reads Provider probability values keyed by the canonical team names',()=>{
 assert.equal(parseProviderTeamAWinProbability({
  status:'estimated',
  probabilities:{'Royal Challengers Bengaluru':72,'Punjab Golden Fighters':28}
 },'Royal Challengers Bengaluru','Punjab Golden Fighters'),0.72);
 assert.equal(parseProviderTeamAWinProbability({probabilities:{'Royal Challengers Bengaluru':72}},'Royal Challengers Bengaluru','Punjab Golden Fighters'),null);
 assert.equal(parseProviderTeamAWinProbability({probabilities:{team1:72,team2:28}},'Royal Challengers Bengaluru','Punjab Golden Fighters'),0.72);
 assert.equal(parseProviderTeamAWinProbability(null,'Team A','Team B'),null);
});


test('liquidity fair probability uses weighted live quotes for both outcomes',()=>{
 const probability=calculateLiquidityFairProbability([
  {selection:'A',odds:1.8,remaining_stake:10000},
  {selection:'A',odds:2.0,remaining_stake:10000},
  {selection:'B',odds:2.5,remaining_stake:20000},
 ]);
 assert.ok(probability!==null&&probability>0.55&&probability<0.57);
});

test('liquidity fallback waits until both outcomes have valid available volume',()=>{
 assert.equal(calculateLiquidityFairProbability([{selection:'A',odds:1.8,remaining_stake:10000}]),null);
 assert.equal(calculateLiquidityFairProbability([
  {selection:'A',odds:1.8,remaining_stake:0},{selection:'B',odds:2.2,remaining_stake:10000}
 ]),null);
});

import {normalizeWinProbabilityForOdds,selectCricketOddsProbability} from './odds-engine';

test('extreme provider probabilities are bounded to executable odds for supported margins',()=>{
 for(const marginBps of [0,250,1000]){
  for(const raw of [0.000001,0.001,0.01,0.5,0.99,0.999,0.999999]){
   const probability=normalizeWinProbabilityForOdds(raw,marginBps);
   const fairA=1/probability, fairB=1/(1-probability);
   assert.ok(fairA>=1.01 && fairA<=1000);
   assert.ok(fairB>=1.01 && fairB<=1000);
   const [effectiveA,effectiveB]=applyTwoWayMargin(fairA,fairB,marginBps);
   assert.ok(effectiveA>=1.01 && effectiveB>=1.01);
  }
 }
});

test('probability normalization rejects invalid input and invalid margin',()=>{
 assert.throws(()=>normalizeWinProbabilityForOdds(1),/INVALID_WIN_PROBABILITY/);
 assert.throws(()=>normalizeWinProbabilityForOdds(0.5,1001),/INVALID_MARKET_MARGIN_BPS/);
});


test('seeds a neutral opening price only when a live market has no existing generated odds',()=>{
 assert.deepEqual(selectCricketOddsProbability({liquidityProbability:null,providerProbability:null,scoreProbability:null,hasExistingOdds:false}),{probabilityA:0.5,source:'OPENING_MARKET'});
 assert.deepEqual(selectCricketOddsProbability({liquidityProbability:null,providerProbability:null,scoreProbability:null,hasExistingOdds:true}),{probabilityA:null,source:null});
});

test('prefers live liquidity, then provider probability, then validated score model',()=>{
 assert.deepEqual(selectCricketOddsProbability({liquidityProbability:0.61,providerProbability:0.58,scoreProbability:0.55,hasExistingOdds:false}),{probabilityA:0.61,source:'LIQUIDITY'});
 assert.deepEqual(selectCricketOddsProbability({liquidityProbability:null,providerProbability:0.58,scoreProbability:0.55,hasExistingOdds:false}),{probabilityA:0.58,source:'PROVIDER_PROBABILITY'});
 assert.deepEqual(selectCricketOddsProbability({liquidityProbability:null,providerProbability:null,scoreProbability:0.55,hasExistingOdds:false}),{probabilityA:0.55,source:'SCORE_MODEL'});
});
