import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {test} from 'node:test';

const admin=await readFile(resolve(process.cwd(),'frontend/src/components/owner/CricketAdminPanel.tsx'),'utf8');
const routes=await readFile(resolve(process.cwd(),'backend/src/cricket/cricket.routes.ts'),'utf8');
const client=await readFile(resolve(process.cwd(),'frontend/src/api/client.ts'),'utf8');

test('Cricket Admin only consumes provider matches and automatic provider scores',()=>{
  assert.ok(admin.includes('ApiClient.getCricketAdminFeed()'));
  assert.ok(admin.includes('Provider API matches only'));
  assert.ok(admin.includes('Automatic live scores'));
  assert.ok(admin.includes('openMatchOdds'));
  assert.ok(admin.includes('initialMatchId={selectedOddsMatchId}'));
  assert.ok(admin.includes('OPEN MATCH · SET ODDS'));
  assert.ok(admin.includes('CricketVirtualTokenAdmin'));
  assert.doesNotMatch(admin,/Create Match|Create Selected Match|Select striker|Select bowler|non-striker|Who got out|Undo Last Ball/i);
  assert.doesNotMatch(admin,/teamASquad|teamBSquad|newBatter|dismissedBatter/);
});

test('all manual match creation, toss, scoring, status and undo routes are retired',()=>{
  const retired=[
    ["cricketRouter.post('/matches'",'MANUAL_CRICKET_MATCHES_DISABLED'],
    ["cricketRouter.post('/matches/:matchId/deliveries'",'MANUAL_CRICKET_SCORING_DISABLED'],
    ["cricketRouter.patch('/matches/:matchId/toss'",'MANUAL_CRICKET_TOSS_DISABLED'],
    ["cricketRouter.patch('/matches/:matchId/status'",'MANUAL_CRICKET_STATUS_DISABLED'],
    ["cricketRouter.post('/matches/:matchId/undo-last-delivery'",'MANUAL_CRICKET_SCORING_DISABLED']
  ] as const;
  for(const [route,error] of retired){
    const start=routes.indexOf(route);
    assert.ok(start>=0,route);
    const handler=routes.slice(start,routes.indexOf('));',start)+3);
    assert.ok(handler.includes('res.status(410)'),route);
    assert.ok(handler.includes(error),route);
  }
});

test('frontend API client exposes no manual cricket score-entry actions',()=>{
  assert.doesNotMatch(client,/createCricketMatchFromFeed|createCricketMatch|undoLastCricketDelivery|addCricketDelivery|updateCricketToss|updateCricketMatchStatus/);
  assert.ok(client.includes('getCricketAdminFeed'));
});
