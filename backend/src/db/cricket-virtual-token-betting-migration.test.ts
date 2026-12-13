import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';

const migration=await readFile(resolve(process.cwd(),'supabase/migrations/20261213190000_cricket_virtual_token_betting.sql'),'utf8');
const routes=await readFile(resolve(process.cwd(),'backend/src/cricket/cricket.routes.ts'),'utf8');

test('cricket virtual tokens use isolated tables and never mutate the cash wallet',()=>{
 assert.match(migration,/CREATE TABLE IF NOT EXISTS public\.cricket_token_accounts/i);
 assert.match(migration,/CREATE TABLE IF NOT EXISTS public\.cricket_token_ledger/i);
 assert.doesNotMatch(migration,/wallet_accounts|wallet_transactions|wallet_balance/i);
 assert.match(migration,/cricket_virtual_bets/);
});
test('bet placement locks match, market and token account and snapshots odds',()=>{
 assert.match(migration,/FROM public\.cricket_matches WHERE id=p_match_id FOR UPDATE/i);
 assert.match(migration,/FROM public\.cricket_betting_markets WHERE match_id=p_match_id FOR UPDATE/i);
 assert.match(migration,/FROM public\.cricket_token_accounts WHERE user_id=p_user_id FOR UPDATE/i);
 assert.match(migration,/potential_return,idempotency_key/i);
 assert.match(migration,/INSERT INTO public\.cricket_token_ledger[\s\S]*'BET_STAKE',-p_stake/i);
});
test('settlement is idempotent by bet state and supports win, loss and void refunds',()=>{
 assert.match(migration,/status='OPEN'/i);
 assert.match(migration,/status='WON'/i);
 assert.match(migration,/status='LOST'/i);
 assert.match(migration,/status='REFUNDED'/i);
 assert.match(migration,/'BET_REFUND',payout/i);
 assert.match(migration,/p_outcome NOT IN \('A','B','VOID'\)/i);
});
test('all virtual token RPCs are service-role only',()=>{
 for(const name of ['cricket_issue_virtual_tokens','cricket_set_betting_market','cricket_place_virtual_token_bet','cricket_settle_virtual_token_bets']){
  assert.ok(migration.includes('GRANT EXECUTE ON FUNCTION public.'+name) && migration.includes('TO service_role'));
 }
 assert.match(migration,/ENABLE ROW LEVEL SECURITY/i);
});
test('HTTP betting endpoints require authenticated users and owner role for controls',()=>{
 assert.match(routes,/post\('\\/virtual-tokens\\/issue', authenticateJWT, requireRole\(UserRole\.OWNER\)/);
 assert.match(routes,/patch\('\\/matches\\/:matchId\\/market', authenticateJWT, requireRole\(UserRole\.OWNER\)/);
 assert.match(routes,/post\('\\/matches\\/:matchId\\/settle', authenticateJWT, requireRole\(UserRole\.OWNER\)/);
 assert.match(routes,/PLAYER_ONLY_VIRTUAL_TOKEN_BETTING/);
});
