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
