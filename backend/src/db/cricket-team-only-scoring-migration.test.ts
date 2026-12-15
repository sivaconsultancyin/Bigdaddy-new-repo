import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {test} from 'node:test';

const migration=await readFile(resolve(process.cwd(),'supabase/migrations/20261215100000_cricket_team_only_scoring.sql'),'utf8');
const admin=await readFile(resolve(process.cwd(),'frontend/src/components/owner/CricketAdminPanel.tsx'),'utf8');

test('Cricket Admin UI has no squad or player selection and exposes runs plus out',()=>{
  assert.doesNotMatch(admin,/Squad|Playing XI|Select striker|Select bowler|non-striker|Who got out/i);
  assert.match(admin,/\[0,1,2,3,4,5,6\]/);
  assert.match(admin,/>OUT</);
  assert.match(admin,/Batting Team/);
  assert.match(admin,/Bowling Team/);
});

test('team-only delivery RPC accepts blank player identities and records runs and wickets',()=>{
  assert.match(migration,/p_batter_runs NOT BETWEEN 0 AND 6/i);
  assert.match(migration,/COALESCE\(p_extras,0\) <> 0/i);
  assert.match(migration,/VALUES \([\s\S]*?'','',[\s\S]*?p_batter_runs,0,'NONE',COALESCE\(p_is_wicket,FALSE\)/i);
  assert.match(migration,/wickets=wickets\+CASE WHEN COALESCE\(p_is_wicket,FALSE\) THEN 1 ELSE 0 END/i);
  assert.match(migration,/legal_balls=next_ball/i);
});
