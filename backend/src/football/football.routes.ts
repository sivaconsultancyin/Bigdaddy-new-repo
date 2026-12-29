import { Router } from 'express';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { authenticateJWT, requireRole, AuthenticatedRequest } from '../middleware/auth.middleware';
import { parseSupabaseHttpsConfig } from '../db/supabase-https';
import { UserRole } from '../../../shared/src/types';
import { backendWalletService } from '../services/wallet.service';
import { broadcastFootballMatches } from '../services/realtime-ws.service';
import { getFootballMatch, getFootballMatches, getFootballMarket, setFootballMatch, setFootballMarket, upsertFootballMatches } from '../sports/sports-push-cache';

export const footballRouter = Router();

function credentials() {
  const config = parseSupabaseHttpsConfig();
  if (!config.configured || !config.valid) throw new Error('FOOTBALL_DATABASE_NOT_CONFIGURED');
  return config.credentials;
}
async function supabase<T>(method: 'GET'|'POST'|'PATCH', path: string, body?: unknown, prefer?: string): Promise<T> {
  const c = credentials();
  const response = await fetch(`${c.url}/rest/v1/${path}`, {
    method, headers: { apikey:c.apiKey, Authorization:`Bearer ${c.apiKey}`, Accept:'application/json',
      ...(body!==undefined?{'Content-Type':'application/json'}:{}), ...(prefer?{Prefer:prefer}:{}) },
    body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(12000),
  });
  const raw=await response.text();let data:any=null;try{data=raw?JSON.parse(raw):null;}catch{}
  if(!response.ok)throw new Error(data?.message||data?.error||`FOOTBALL_STORAGE_HTTP_${response.status}`);
  return data as T;
}
function uuidOrNull(value:unknown):string|null{
  const id=String(value||'');
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)?id:null;
}
function publicMatch(row:any){return{id:row.id,teamA:row.team_a,teamB:row.team_b,matchDate:row.match_date,startTime:row.start_time,
  durationMinutes:row.duration_minutes,status:row.status,teamAScore:row.team_a_score,teamBScore:row.team_b_score,
  result:row.result,updatedAt:row.updated_at};}
// Provider-to-backend football feed. All match snapshots remain in transient memory.
const MAX_WEBHOOK_CLOCK_SKEW_SECONDS = 300;
footballRouter.post('/webhook', async (req, res) => {
  const secret = String(process.env.FOOTBALL_PROVIDER_WEBHOOK_SECRET || '').trim();
  if (!secret) return res.status(503).json({ error: 'FOOTBALL_WEBHOOK_NOT_CONFIGURED' });
  const timestamp = String(req.get('x-football-timestamp') || '');
  const signature = String(req.get('x-football-signature') || '');
  const encoded = (req.body as { payload?: unknown } | null)?.payload;
  if (!/^\d{10}$/.test(timestamp) || !/^sha256=[a-f0-9]{64}$/i.test(signature) ||
      typeof encoded !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    return res.status(401).json({ error: 'FOOTBALL_WEBHOOK_SIGNATURE_INVALID' });
  }
  const seconds = Number(timestamp);
  if (!Number.isSafeInteger(seconds) || Math.abs(Math.floor(Date.now() / 1000) - seconds) > MAX_WEBHOOK_CLOCK_SKEW_SECONDS) {
    return res.status(401).json({ error: 'FOOTBALL_WEBHOOK_TIMESTAMP_EXPIRED' });
  }
  const expected = createHmac('sha256', secret).update(timestamp + '.' + encoded, 'ascii').digest();
  const supplied = Buffer.from(signature.slice('sha256='.length), 'hex');
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return res.status(401).json({ error: 'FOOTBALL_WEBHOOK_SIGNATURE_INVALID' });
  }
  const decoded = Buffer.from(encoded, 'base64');
  if (decoded.toString('base64') !== encoded) return res.status(400).json({ error: 'FOOTBALL_WEBHOOK_PAYLOAD_INVALID' });
  let payload: any;
  try { payload = JSON.parse(decoded.toString('utf8')); } catch {
    return res.status(400).json({ error: 'FOOTBALL_WEBHOOK_PAYLOAD_INVALID' });
  }
  const matches = Array.isArray(payload?.matches) ? payload.matches
    : payload?.match && typeof payload.match === 'object' ? [payload.match]
    : payload && typeof payload === 'object' && payload.id ? [payload] : [];
  if (!matches.length) return res.status(400).json({ error: 'FOOTBALL_WEBHOOK_PAYLOAD_INVALID' });
  const accepted = upsertFootballMatches(matches);
  if (!accepted) return res.status(422).json({ error: 'FOOTBALL_WEBHOOK_MATCHES_INVALID' });
  const snapshot = getFootballMatches();
  const delivered = broadcastFootballMatches(snapshot);
  return res.status(202).json({ accepted: true, matchesAccepted: accepted, uiClientsReached: delivered });
});

footballRouter.get('/matches',(_req,res)=>{
  return res.json({ matches: getFootballMatches().map(publicMatch), source: 'provider_push_cache' });
});
footballRouter.get('/matches/:matchId',(req,res)=>{
  const match = getFootballMatch(String(req.params.matchId));
  if (!match) return res.status(404).json({ error: 'FOOTBALL_MATCH_NOT_FOUND' });
  return res.json({ match: publicMatch(match) });
});
footballRouter.get('/matches/:matchId/market',authenticateJWT,(req,res)=>{
  const match = getFootballMatch(String(req.params.matchId));
  if (!match) return res.status(404).json({ error: 'FOOTBALL_MATCH_NOT_FOUND' });
  return res.json({ match: publicMatch(match), market: getFootballMarket(String(req.params.matchId)) });
});
footballRouter.patch('/matches/:matchId/market',authenticateJWT,requireRole(UserRole.OWNER,UserRole.FOOTBALL_ADMIN),async(req:AuthenticatedRequest,res)=>{
  const n=(key:string)=>Number(req.body?.[key]);
  const values=[n('backOddsA'),n('layOddsA'),n('backOddsB'),n('layOddsB'),n('backOddsDraw'),n('layOddsDraw')];
  if(!values.every(v=>Number.isFinite(v)&&v>=1.01&&v<=1000)||values[1]<values[0]||values[3]<values[2]||values[5]<values[4])
    return res.status(400).json({error:'INVALID_FOOTBALL_ODDS'});
  try{const market=await supabase<any>('POST','rpc/football_set_market_odds',{
    p_match_id:String(req.params.matchId),p_back_a:values[0],p_lay_a:values[1],p_back_b:values[2],p_lay_b:values[3],
    p_back_draw:values[4],p_lay_draw:values[5],p_open:req.body?.bettingOpen===true,p_actor_id:uuidOrNull(req.user!.id)});
    if (market) setFootballMarket(String(req.params.matchId), market);
    return res.json({market});
  }catch(error:any){return res.status(400).json({error:error.message||'FOOTBALL_ODDS_UPDATE_FAILED'});}
});
footballRouter.post('/matches/:matchId/bets',authenticateJWT,async(req:AuthenticatedRequest,res)=>{
  if(req.user!.role!==UserRole.PLAYER)return res.status(403).json({error:'PLAYER_ONLY_BETTING'});
  const selection=String(req.body?.selection||'').toUpperCase(),side=String(req.body?.side||'').toUpperCase();
  const amount=String(req.body?.amount||'').trim(),key=String(req.get('Idempotency-Key')||'').trim();
  if(!['A','B','DRAW'].includes(selection)||!['BACK','LAY'].includes(side)||
    !/^(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,2})?$/.test(amount)||Number(amount)<=0||Number(amount)>100000||key.length<8)
    return res.status(400).json({error:'INVALID_FOOTBALL_BET'});
  try{const result=await supabase<any>('POST','rpc/football_place_bet',{
    p_match_id:String(req.params.matchId),p_user_id:req.user!.id,p_selection:selection,p_side:side,p_stake:amount,p_key:key});
    const wallet=await backendWalletService.getWalletByUserId(req.user!.id,UserRole.PLAYER);
    return res.status(201).json({...result,balance:wallet?.balance??result?.balance??null});
  }catch(error:any){return res.status(400).json({error:error.message||'FOOTBALL_BET_FAILED'});}
});
footballRouter.get('/matches/:matchId/bets',authenticateJWT,async(req:AuthenticatedRequest,res)=>{
  try{const id=encodeURIComponent(String(req.params.matchId));
    const own=[UserRole.OWNER,UserRole.FOOTBALL_ADMIN].includes(req.user!.role)?'':`&user_id=eq.${encodeURIComponent(req.user!.id)}`;
    const rows=await supabase<any[]>('GET',`football_bets?select=id,match_id,user_id,selection,bet_side,odds,stake,liability,potential_return,status,created_at,settled_at&match_id=eq.${id}${own}&order=created_at.desc&limit=100`);
    return res.json({bets:rows||[]});}
  catch(error:any){return res.status(503).json({error:error.message||'FOOTBALL_BET_HISTORY_UNAVAILABLE'});}
});
footballRouter.post('/matches/:matchId/settle',authenticateJWT,requireRole(UserRole.OWNER,UserRole.FOOTBALL_ADMIN),async(req:AuthenticatedRequest,res)=>{
  const outcome=String(req.body?.outcome||'').toUpperCase();
  if(!['A','B','DRAW','VOID'].includes(outcome))return res.status(400).json({error:'INVALID_FOOTBALL_OUTCOME'});
  try{const result=await supabase<any>('POST','rpc/football_settle_bets',{
    p_match_id:String(req.params.matchId),p_outcome:outcome,p_actor_id:uuidOrNull(req.user!.id)});
    return res.json(result);}
  catch(error:any){return res.status(400).json({error:error.message||'FOOTBALL_SETTLEMENT_FAILED'});}
});
footballRouter.post('/matches',authenticateJWT,requireRole(UserRole.OWNER,UserRole.FOOTBALL_ADMIN),async(req:AuthenticatedRequest,res)=>{
  const teamA=String(req.body?.teamA||'').trim(),teamB=String(req.body?.teamB||'').trim();
  const matchDate=String(req.body?.matchDate||''),startTime=String(req.body?.startTime||''),duration=Number(req.body?.durationMinutes);
  const scheduled=new Date(`${matchDate}T${startTime}:00+05:30`);
  if(!teamA||!teamB||teamA.length>80||teamB.length>80||teamA.toLowerCase()===teamB.toLowerCase()||
    !/^\d{4}-\d{2}-\d{2}$/.test(matchDate)||!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(startTime)||
    !Number.isFinite(scheduled.getTime())||scheduled.getTime()<=Date.now()||![45,60,90,120].includes(duration))
    return res.status(400).json({error:'INVALID_FOOTBALL_MATCH'});
  try{const id=randomUUID();const rows=await supabase<any[]>('POST','football_matches?select=*',{
    id,team_a:teamA,team_b:teamB,match_date:matchDate,start_time:startTime,duration_minutes:duration,status:'UPCOMING',
    team_a_score:0,team_b_score:0,created_by:uuidOrNull(req.user!.id),updated_by:uuidOrNull(req.user!.id)},'return=representation');
    if (rows?.[0]) { setFootballMatch(String(rows[0].id), rows[0]); broadcastFootballMatches(getFootballMatches()); }
    return res.status(201).json({match:publicMatch(rows[0])});}
  catch(error:any){return res.status(400).json({error:error.message||'FOOTBALL_MATCH_CREATE_FAILED'});}
});
footballRouter.patch('/matches/:matchId/goal',authenticateJWT,requireRole(UserRole.OWNER,UserRole.FOOTBALL_ADMIN),async(req:AuthenticatedRequest,res)=>{
  const side=String(req.body?.team||'').toUpperCase();if(!['A','B'].includes(side))return res.status(400).json({error:'INVALID_GOAL_TEAM'});
  try{const rows=await supabase<any[]>('POST','rpc/football_record_goal',{p_match_id:String(req.params.matchId),p_team:side,p_actor_id:uuidOrNull(req.user!.id)});
    if(!rows?.[0])return res.status(404).json({error:'FOOTBALL_MATCH_NOT_FOUND'});setFootballMatch(String(rows[0].id),rows[0]);broadcastFootballMatches(getFootballMatches());return res.json({match:publicMatch(rows[0])});}
  catch(error:any){return res.status(400).json({error:error.message||'FOOTBALL_GOAL_UPDATE_FAILED'});}
});
footballRouter.patch('/matches/:matchId/status',authenticateJWT,requireRole(UserRole.OWNER,UserRole.FOOTBALL_ADMIN),async(req:AuthenticatedRequest,res)=>{
  const status=String(req.body?.status||'').toUpperCase();
  if(!['LIVE','COMPLETED','UPCOMING'].includes(status))return res.status(400).json({error:'INVALID_FOOTBALL_STATUS'});
  try{const id=encodeURIComponent(String(req.params.matchId));
    const rows=await supabase<any[]>('PATCH',`football_matches?id=eq.${id}&select=*`,{status,updated_by:uuidOrNull(req.user!.id),updated_at:new Date().toISOString()},'return=representation');
    if(!rows?.[0])return res.status(404).json({error:'FOOTBALL_MATCH_NOT_FOUND'});setFootballMatch(String(rows[0].id),rows[0]);broadcastFootballMatches(getFootballMatches());return res.json({match:publicMatch(rows[0])});}
  catch(error:any){return res.status(400).json({error:error.message||'FOOTBALL_STATUS_UPDATE_FAILED'});}
});
