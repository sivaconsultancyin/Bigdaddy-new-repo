import assert from 'node:assert/strict';
import {test} from 'node:test';
import {applyTwoWayMargin,priceFancyMarket,priceStandardMarket} from './odds-engine';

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

import {calculateScoreDrivenWinProbability,scoreDrivenFairOdds} from './odds-engine';

const baseScore={format:'T20',oversLimit:20,currentInnings:2,runs:140,wickets:4,legalBalls:90,target:181,battingTeam:'Team A',bowlingTeam:'Team B',teamA:'Team A',teamB:'Team B'};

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
