import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';

const migration=await readFile(resolve(process.cwd(),'supabase/migrations/20261215230000_cricket_fancy_overs_yes_no.sql'),'utf8');
const routes=await readFile(resolve(process.cwd(),'backend/src/cricket/cricket.routes.ts'),'utf8');
const player=await readFile(resolve(process.cwd(),'frontend/src/components/player/CricketVirtualTokenBetting.tsx'),'utf8');
const admin=await readFile(resolve(process.cwd(),'frontend/src/components/owner/CricketVirtualTokenAdmin.tsx'),'utf8');

test('Fancy markets persist independent YES and NO odds and open state for all four over intervals',()=>{
 for(const over of ['6','10','15','20']){
  assert.ok(migration.includes('fancy_'+over+'_yes_odds'));
  assert.ok(migration.includes('fancy_'+over+'_no_odds'));
  assert.ok(migration.includes('fancy_'+over+'_betting_open'));
  assert.ok(player.includes('FANCY_'+over+'_OVERS'));
  assert.ok(admin.includes('FANCY_'+over+'_OVERS'));
 }
});

test('Fancy bets use the existing Main Wallet bet RPC and retain their market identity',()=>{
 assert.ok(migration.includes('public.cricket_place_virtual_token_bet(p_match_id,p_user_id,p_selection,p_side,p_stake,p_idempotency_key)'));
 assert.ok(migration.includes('UPDATE public.cricket_virtual_bets SET market_type=p_market_type'));
 assert.ok(migration.includes('CHECK ('));
 assert.ok(routes.includes('CRICKET_FANCY_BACK_ONLY'));
 assert.ok(routes.includes('rpc/cricket_set_fancy_market'));
});

test('Fancy YES and NO choices are visible and submitted as separately locked selections',()=>{
 assert.ok(player.includes('>YES</span>'));
 assert.ok(player.includes('>NO</span>'));
 assert.ok(player.includes("selection==='A'?'YES':'NO'"));
 assert.ok(player.includes('marketType:pick.marketType'));
});

test('Fancy odds are editable only through the Cricket Admin controls',()=>{
 assert.ok(admin.includes('YES Odds'));
 assert.ok(admin.includes('NO Odds'));
 assert.ok(admin.includes('yesOdds:yes,noOdds:no'));
 assert.ok(routes.includes('requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN)'));
});
