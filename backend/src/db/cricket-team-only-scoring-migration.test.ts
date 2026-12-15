import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {test} from 'node:test';

const migration=await readFile(resolve(process.cwd(),'supabase/migrations/20261215100000_cricket_team_only_scoring.sql'),'utf8');
const admin=await readFile(resolve(process.cwd(),'frontend/src/components/owner/CricketAdminPanel.tsx'),'utf8');
const routes=await readFile(resolve(process.cwd(),'backend/src/cricket/cricket.routes.ts'),'utf8');

test('Cricket Admin UI only exposes team selection, runs and out',()=>{
  assert.doesNotMatch(admin,/\bSquad\b|Playing XI|Select striker|Select bowler|non-striker|Who got out/i);
  assert.doesNotMatch(admin,/teamASquad|teamBSquad|newBatter|dismissedBatter|striker|bowler/i);
  assert.match(admin,/\[0,1,2,3,4,5,6\]/);
  assert.match(admin,/>OUT</);
  assert.match(admin,/Batting Team/);
  assert.match(admin,/Bowling Team/);
});

test('team-only delivery RPC records legal balls, runs and wickets without player identities',()=>{
  assert.match(migration,/p_batter_runs NOT BETWEEN 0 AND 6/i);
  assert.match(migration,/COALESCE\(p_extras,0\) <> 0/i);
  assert.match(migration,/m.id,m.current_innings,m.legal_balls\/6,m.legal_balls%6\+1,'',''/i);
  assert.match(migration,/wickets=wickets\+CASE WHEN COALESCE\(p_is_wicket,FALSE\) THEN 1 ELSE 0 END/i);
  assert.match(migration,/legal_balls=next_ball/i);
});

test('match creation does not require squad members and live scoring validates the two teams only',()=>{
  assert.match(routes,/team_a_squad:\[\], team_b_squad:\[\]/);
  assert.doesNotMatch(routes,/CRICKET_PLAYING_XI_MUST_HAVE_10_TO_25_FROM_SQUAD/);
  assert.match(routes,/CRICKET_INNINGS_TEAMS_NOT_SET/);
  assert.match(routes,/p_batter:'',p_bowler:''/);
});
