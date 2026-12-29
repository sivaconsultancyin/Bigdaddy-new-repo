import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildOrderBookSnapshot,cancelExchangeOrder,layLiabilityPaise,matchExchangeOrder,reserveForOrderPaise,settleExchangeMatch,type ExchangeOrder } from './matching-engine';
function order(overrides:Partial<ExchangeOrder>={}):ExchangeOrder{
 const base:ExchangeOrder={id:'o1',marketId:'m1',userId:'u1',selection:'A',side:'BACK',oddsCents:220,
  stakePaise:10000,remainingPaise:10000,remainingReservePaise:10000,sequence:1,createdAt:1,status:'OPEN',liquiditySource:'PLAYER'};
 const merged={...base,...overrides};
 if(overrides.side==='LAY'&&overrides.remainingReservePaise===undefined)merged.remainingReservePaise=reserveForOrderPaise('LAY',merged.remainingPaise,merged.oddsCents);
 return merged;
}
test('Back minimum and Lay maximum cross in the correct direction',()=>{
 const back=order({id:'b',userId:'buyer',side:'BACK',oddsCents:200,sequence:10});
 const lay=order({id:'l',userId:'seller',side:'LAY',oddsCents:220,sequence:2});
 const result=matchExchangeOrder(back,[lay],1);assert.equal(result.matches.length,1);assert.equal(result.matches[0].oddsCents,220);
 const noCross=matchExchangeOrder(order({id:'b2',userId:'buyer',oddsCents:230}),[lay],2);assert.equal(noCross.matches.length,0);
});
test('best resting price and FIFO sequence are applied',()=>{
 const incoming=order({id:'b',userId:'buyer',oddsCents:200,stakePaise:15000,remainingPaise:15000,remainingReservePaise:15000});
 const late=order({id:'l3',userId:'s3',side:'LAY',oddsCents:220,sequence:8});
 const early=order({id:'l2',userId:'s2',side:'LAY',oddsCents:210,sequence:2});
 const fifo=order({id:'l1',userId:'s1',side:'LAY',oddsCents:210,sequence:1});
 const result=matchExchangeOrder(incoming,[late,early,fifo],1);
 assert.deepEqual(result.matches.map(x=>x.layOrderId),['l3','l1']);
 assert.deepEqual(result.matches.map(x=>x.oddsCents),[220,210]);
});
test('incoming Lay consumes the lowest Back odds first, then FIFO',()=>{
 const incoming=order({id:'lay',userId:'layer',side:'LAY',oddsCents:230,stakePaise:15000,remainingPaise:15000,remainingReservePaise:19500});
 const high=order({id:'back-high',userId:'b2',oddsCents:210,sequence:2});
 const lowLate=order({id:'back-low-late',userId:'b3',oddsCents:200,sequence:8});
 const lowEarly=order({id:'back-low-early',userId:'b1',oddsCents:200,sequence:1});
 const result=matchExchangeOrder(incoming,[high,lowLate,lowEarly],1);
 assert.deepEqual(result.matches.map(x=>x.backOrderId),['back-low-early','back-low-late']);
 assert.deepEqual(result.matches.map(x=>x.oddsCents),[200,200]);
});
test('partial fills reduce unmatched stake and reserve',()=>{
 const incoming=order({id:'b',userId:'buyer',stakePaise:15000,remainingPaise:15000,remainingReservePaise:15000});
 const resting=order({id:'l',userId:'seller',side:'LAY',oddsCents:220,stakePaise:6000,remainingPaise:6000,remainingReservePaise:7200});
 const result=matchExchangeOrder(incoming,[resting],5);
 assert.equal(result.matches[0].stakePaise,6000);assert.equal(result.matches[0].layLiabilityPaise,7200);
 assert.equal(result.incoming.remainingPaise,9000);assert.equal(result.incoming.remainingReservePaise,9000);
 assert.equal(result.orders[0].remainingPaise,0);assert.equal(result.orders[0].remainingReservePaise,0);
});
test('incoming Lay receives price improvement and releases excess reserve',()=>{
 const lay=order({id:'l',userId:'seller',side:'LAY',oddsCents:230,stakePaise:10000,remainingPaise:10000,remainingReservePaise:13000});
 const back=order({id:'b',userId:'buyer',oddsCents:210,stakePaise:10000,remainingPaise:10000,remainingReservePaise:10000});
 const result=matchExchangeOrder(lay,[back],3);
 assert.equal(result.matches[0].oddsCents,210);assert.equal(result.matches[0].layLiabilityPaise,11000);
 assert.equal(result.matches[0].layReserveReleasePaise,2000);assert.equal(result.incoming.remainingReservePaise,0);
});
test('tiny partial Lay fills never consume reserve required by unmatched remainder',()=>{
 const lay=order({id:'l',userId:'seller',side:'LAY',oddsCents:150,stakePaise:2,remainingPaise:2,remainingReservePaise:1});
 const partial=matchExchangeOrder(order({id:'b1',userId:'buyer',oddsCents:140,stakePaise:1,remainingPaise:1,remainingReservePaise:1}),[lay],1);
 assert.equal(partial.matches.length,0);
 const full=matchExchangeOrder(order({id:'b2',userId:'buyer',oddsCents:140,stakePaise:2,remainingPaise:2,remainingReservePaise:2}),[lay],2);
 assert.equal(full.matches.length,1);assert.equal(full.matches[0].layLiabilityPaise,1);assert.equal(full.orders[0].remainingReservePaise,0);
});
test('Lay liability rounds up to a funded whole paise',()=>{
 assert.equal(layLiabilityPaise(1234,220),1481);assert.equal(layLiabilityPaise(50,201),51);assert.equal(layLiabilityPaise(1,150),1);
});
test('settlement pays only matched counterparty funds and VOID refunds both sides',()=>{
 const match={id:'m1',marketId:'market',selection:'A',backOrderId:'b',layOrderId:'l',backUserId:'back',layUserId:'lay',
  oddsCents:220,stakePaise:10000,layLiabilityPaise:12000,layReserveReleasePaise:0,sequence:1};
 assert.deepEqual(settleExchangeMatch(match,'A'),{backPayoutPaise:22000,layPayoutPaise:0,winner:'BACK'});
 assert.deepEqual(settleExchangeMatch(match,'B'),{backPayoutPaise:0,layPayoutPaise:22000,winner:'LAY'});
 assert.deepEqual(settleExchangeMatch(match,'VOID'),{backPayoutPaise:10000,layPayoutPaise:12000,winner:'REFUND'});
});
test('self-match is blocked and non-crossing orders remain open',()=>{
 const incoming=order({id:'b',userId:'same',oddsCents:200});
 const own=order({id:'l1',userId:'same',side:'LAY',oddsCents:220});
 const far=order({id:'l2',userId:'other',side:'LAY',oddsCents:190});
 const result=matchExchangeOrder(incoming,[own,far],1);assert.equal(result.matches.length,0);assert.equal(result.incoming.status,'OPEN');
});
test('cancellation is owner-scoped and releases only remaining reserve',()=>{
 const partial=order({id:'p',remainingPaise:4000,stakePaise:10000,remainingReservePaise:4000,status:'PARTIAL'});
 const cancelled=cancelExchangeOrder(partial,'u1');assert.equal(cancelled.releasedReservePaise,4000);
 assert.equal(cancelled.order.status,'CANCELLED');assert.equal(cancelled.order.remainingPaise,0);
 assert.throws(()=>cancelExchangeOrder(partial,'other'),/NOT_OWNED/);
});
test('order book reports best Back and Lay levels',()=>{
 const back=order({id:'b',oddsCents:260});const lay=order({id:'l',userId:'u2',side:'LAY',oddsCents:250});
 const book=buildOrderBookSnapshot('m1','A',[back,lay],5000,7);
 assert.equal(book.bestBackOddsCents,250);assert.equal(book.bestLayOddsCents,260);assert.equal(book.spreadOddsCents,10);
 assert.equal(book.matchedVolumePaise,5000);
});
test('invalid prices, unsafe values and malformed stakes are rejected',()=>{
 assert.throws(()=>matchExchangeOrder(order({oddsCents:100}),[],1),/INVALID_EXCHANGE_ORDER/);
 assert.throws(()=>matchExchangeOrder(order({stakePaise:0,remainingPaise:0,remainingReservePaise:0}),[],1),/INVALID_EXCHANGE_ORDER/);
 assert.throws(()=>matchExchangeOrder(order({remainingReservePaise:Number.MAX_SAFE_INTEGER}),[],1),/INVALID_EXCHANGE_ORDER/);
});
