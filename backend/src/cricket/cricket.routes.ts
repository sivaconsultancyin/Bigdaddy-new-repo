import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { authenticateJWT, requireRole, AuthenticatedRequest } from '../middleware/auth.middleware';
import { db } from '../db/storage';
import { parseSupabaseHttpsConfig } from '../db/supabase-https';
import { UserRole } from '../../../shared/src/types';
import { SYSTEM_WALLETS } from '../../../shared/src/constants';
import { backendWalletService } from '../services/wallet.service';

export const cricketRouter = Router();

function getCredentials() {
  const config = parseSupabaseHttpsConfig();
  if (!config.configured || !config.valid) throw new Error('CRICKET_DATABASE_NOT_CONFIGURED');
  return config.credentials;
}

async function supabaseRequest<T>(method: 'GET'|'POST'|'PATCH', path: string, body?: unknown, prefer?: string): Promise<T> {
  const credentials = getCredentials();
  const response = await fetch(`${credentials.url}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: credentials.apiKey,
      Authorization: `Bearer ${credentials.apiKey}`,
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(prefer ? { Prefer: prefer } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(12000),
  });
  const raw = await response.text();
  let data: any = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { data = null; }
  if (!response.ok) {
    const error = new Error(data?.message || data?.error || `CRICKET_STORAGE_HTTP_${response.status}`);
    (error as any).status = response.status;
    throw error;
  }
  return data as T;
}

function publicMatch(row: any) {
  return {
    id: row.id, tournament: row.tournament, format: row.format, matchCategory: row.match_category || 'INTERNATIONAL',
    teamA: row.team_a, teamB: row.team_b, teamASquad:row.team_a_squad||row.team_a_players||[], teamBSquad:row.team_b_squad||row.team_b_players||[], venue: row.venue, matchDate: row.match_date, startTime: row.start_time,
    oversLimit: row.overs_limit, teamAPlayers: row.team_a_players || [], teamBPlayers: row.team_b_players || [],
    teamACaptain: row.team_a_captain, teamBCaptain: row.team_b_captain,
    teamAWicketkeeper: row.team_a_wicketkeeper, teamBWicketkeeper: row.team_b_wicketkeeper, status: row.status,
    currentInnings: row.current_innings, runs: row.runs, wickets: row.wickets,
    legalBalls: row.legal_balls, extras: row.extras, target: row.target,
    result: row.result, battingTeam: row.batting_team, bowlingTeam: row.bowling_team,
    tossWinner: row.toss_winner, tossDecision: row.toss_decision,
    striker: row.striker, nonStriker: row.non_striker, currentBowler: row.current_bowler,
    updatedAt: row.updated_at,
  };
}


function sigmoid(value:number) { return 1/(1+Math.exp(-Math.max(-8,Math.min(8,value)))); }
function automaticCricketMarket(match:any, existing:any) {
  let probabilityA=0.5;
  const format=String(match.format||'T20').toUpperCase();
  const oversLimit=Math.max(1,Number(match.overs_limit)||20);
  const ballsPerInnings=oversLimit*6;
  const balls=Math.max(0,Math.min(ballsPerInnings,Number(match.legal_balls)||0));
  const runs=Math.max(0,Number(match.runs)||0);
  const wickets=Math.max(0,Math.min(10,Number(match.wickets)||0));
  const innings=Number(match.current_innings)||1;
  const batting=match.batting_team;
  const battingIsA=batting===match.team_a;
  if(match.status==='INNINGS_BREAK') {
    probabilityA=0.5;
  } else if(match.status==='LIVE') {
    if(innings===1 && batting) {
      const remainingOvers=Math.max(0,(ballsPerInnings-balls)/6);
      const currentRate=balls>0?runs/(balls/6):(format==='ODI'?5.4:8.0);
      const projected=runs+remainingOvers*currentRate*(0.58+Math.max(0,10-wickets)*0.042);
      const par=oversLimit*(format==='ODI'?5.35:7.9);
      const pBat=0.05+0.90*sigmoid((projected-par)/(format==='ODI'?34:25));
      probabilityA=battingIsA?pBat:1-pBat;
    } else if(innings===2 && batting && Number(match.target)>0) {
      const remainingRuns=Math.max(0,Number(match.target)-runs);
      const remainingBalls=Math.max(0,ballsPerInnings-balls);
      const requiredRate=remainingBalls>0?remainingRuns/(remainingBalls/6):remainingRuns>0?1000:0;
      const parRate=format==='ODI'?5.35:7.9;
      const wicketAdjustment=(5-wickets)*0.20*Math.min(1,balls/30);
      const pBat=0.05+0.90*sigmoid((parRate-requiredRate)*0.62+wicketAdjustment);
      probabilityA=battingIsA?pBat:1-pBat;
    }
  } else if(match.toss_winner && match.batting_team) {
    const advantage=String(match.toss_decision||'')==='BAT'?0.025:0.015;
    probabilityA=match.batting_team===match.team_a?0.5+advantage:0.5-advantage;
  }
  probabilityA=Math.max(0.05,Math.min(0.95,probabilityA));
  const price=(p:number,margin:number)=>Math.max(1.01,Math.min(1000,Math.round((margin/p)*100)/100));
  const probabilityB=1-probabilityA;
  const backA=price(probabilityA,0.98),backB=price(probabilityB,0.98);
  return {probabilityA:Number(probabilityA.toFixed(6)),backOddsA:backA,layOddsA:Math.max(backA,price(probabilityA,1.02)),backOddsB:backB,layOddsB:Math.max(backB,price(probabilityB,1.02)),bettingOpen:!['COMPLETED','ABANDONED'].includes(String(match.status))&&(existing?.betting_open!==false)};
}
async function refreshAutomaticCricketMarket(match:any, existing:any) {
  const m=automaticCricketMarket(match,existing);
  const saved=await supabaseRequest<any>('POST','rpc/cricket_set_auto_market',{
    p_match_id:String(match.id),p_probability_a:m.probabilityA,p_back_odds_a:m.backOddsA,
    p_lay_odds_a:m.layOddsA,p_back_odds_b:m.backOddsB,p_lay_odds_b:m.layOddsB,p_betting_open:m.bettingOpen
  });
  return saved?.market||null;
}

// Cricket Admin identities authenticate through the standard username/password login.

cricketRouter.get('/fixtures', async (req, res) => {
  const month = String(req.query.month || '2027-01');
  if (!/^\d{4}-\d{2}$/.test(month)) return res.status(400).json({ error:'INVALID_FIXTURE_MONTH' });
  const [year, monthNumber] = month.split('-').map(Number);
  if (monthNumber < 1 || monthNumber > 12) return res.status(400).json({ error:'INVALID_FIXTURE_MONTH' });
  const fromDate = `${month}-01`;
  const toDate = new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0,10);
  try {
    const rows = await supabaseRequest<any[]>('GET', `cricket_fixtures?select=*&match_date=gte.${fromDate}&match_date=lt.${toDate}&order=match_date.asc,start_time.asc&limit=500`);
    return res.json({ fixtures:(rows || []).map((row:any) => ({
      id:row.fixture_key, tournament:row.tournament, category:row.category, format:row.format,
      teamA:row.team_a, teamB:row.team_b, matchDate:row.match_date, endDate:row.end_date,
      startTime:row.start_time, timeZone:row.time_zone, venue:row.venue,
      sourceName:row.source_name, sourceUrl:row.source_url, status:row.status,
    })) });
  } catch (error:any) {
    return res.status(503).json({ error:error.message || 'CRICKET_FIXTURES_UNAVAILABLE' });
  }
});

cricketRouter.get('/matches', async (_req, res) => {
  try {
    const rows = await supabaseRequest<any[]>('GET', 'cricket_matches?select=*&order=updated_at.desc&limit=50');
    return res.json({ matches: (Array.isArray(rows) ? rows : []).map(publicMatch) });
  } catch (error: any) {
    return res.status(503).json({ error: error.message || 'CRICKET_SCORES_UNAVAILABLE' });
  }
});

cricketRouter.get('/matches/:matchId', async (req, res) => {
  try {
    const matchId = encodeURIComponent(String(req.params.matchId));
    const rows = await supabaseRequest<any[]>('GET', `cricket_matches?select=*&id=eq.${matchId}&limit=1`);
    if (!rows?.[0]) return res.status(404).json({ error: 'CRICKET_MATCH_NOT_FOUND' });
    const deliveries = await supabaseRequest<any[]>('GET', `cricket_deliveries?select=id,innings,over_number,ball_in_over,batter,bowler,batter_runs,extras,extra_type,is_wicket,wicket_type,total_runs,legal_ball,created_at&match_id=eq.${matchId}&order=id.desc&limit=120`);
    return res.json({ match: publicMatch(rows[0]), deliveries: (deliveries || []).reverse() });
  } catch (error: any) {
    return res.status(503).json({ error: error.message || 'CRICKET_MATCH_UNAVAILABLE' });
  }
});


cricketRouter.get('/virtual-tokens/me', authenticateJWT, requireRole(UserRole.PLAYER), async (req: AuthenticatedRequest, res) => {
  try {
    const wallet = await backendWalletService.getWalletByUserId(req.user!.id, UserRole.PLAYER);
    if (!wallet) return res.status(404).json({ error: 'MAIN_WALLET_NOT_FOUND' });
    return res.json({ balance: wallet.balance, currency: 'VIRTUAL_TOKEN', walletId: wallet.id });
  } catch (error: any) {
    return res.status(503).json({ error: error.message || 'MAIN_WALLET_BALANCE_UNAVAILABLE' });
  }
});
cricketRouter.get('/matches/:matchId/market', authenticateJWT, async(req:AuthenticatedRequest,res)=>{
  try{
    const id=encodeURIComponent(String(req.params.matchId));
    const [matches,markets]=await Promise.all([
      supabaseRequest<any[]>('GET',`cricket_matches?select=*&id=eq.${id}&limit=1`),
      supabaseRequest<any[]>('GET',`cricket_betting_markets?select=*&match_id=eq.${id}&limit=1`)
    ]);
    if(!matches?.[0])return res.status(404).json({error:'CRICKET_MATCH_NOT_FOUND'});
    const market=await refreshAutomaticCricketMarket(matches[0],markets?.[0]||null);
    return res.json({match:publicMatch(matches[0]),market});
  }catch(error:any){return res.status(503).json({error:error.message||'CRICKET_MARKET_UNAVAILABLE'});}
});
cricketRouter.patch('/matches/:matchId/market', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async(req:AuthenticatedRequest,res)=>{
  const oddsA=Number(req.body?.oddsA),oddsB=Number(req.body?.oddsB),bettingOpen=req.body?.bettingOpen!==false;
  if(!Number.isFinite(oddsA)||!Number.isFinite(oddsB)||oddsA<1||oddsB<1||oddsA>1000||oddsB>1000)return res.status(400).json({error:'INVALID_CRICKET_ODDS'});
  try{
    const result=await supabaseRequest<any>('POST','rpc/cricket_set_betting_market',{p_match_id:String(req.params.matchId),p_odds_a:oddsA,p_odds_b:oddsB,p_betting_open:bettingOpen,p_actor_id:req.user!.id});
    return res.json(result);
  }catch(error:any){return res.status(400).json({error:error.message||'CRICKET_MARKET_UPDATE_FAILED'});}
});
cricketRouter.post('/matches/:matchId/bets', authenticateJWT, async (req: AuthenticatedRequest, res) => {
  if (req.user!.role !== UserRole.PLAYER) return res.status(403).json({ error: 'PLAYER_ONLY_VIRTUAL_TOKEN_BETTING' });
  const selection=String(req.body?.selection||'').toUpperCase();
  const side=String(req.body?.side||'BACK').toUpperCase();
  const amount=String(req.body?.amount||'').trim();
  const idempotencyKey=String(req.get('Idempotency-Key')||'').trim();
  if(!['A','B'].includes(selection)||!['BACK','LAY'].includes(side)||!/^(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,2})?$/.test(amount)||Number(amount)<=0||Number(amount)>100000||!idempotencyKey)
    return res.status(400).json({error:'INVALID_CRICKET_BET_OR_IDEMPOTENCY_KEY'});
  try{
    const playerWallet=await backendWalletService.getWalletByUserId(req.user!.id,UserRole.PLAYER);
    const escrowWallet=await backendWalletService.getWallet(SYSTEM_WALLETS.BET_ESCROW);
    if(!playerWallet||!escrowWallet)return res.status(503).json({error:'MAIN_WALLET_OR_ESCROW_UNAVAILABLE'});
    const matchRows=await supabaseRequest<any[]>('GET',`cricket_matches?select=*&id=eq.${encodeURIComponent(String(req.params.matchId))}&limit=1`);
    if(!matchRows?.[0])return res.status(404).json({error:'CRICKET_MATCH_NOT_FOUND'});
    const marketRows=await supabaseRequest<any[]>('GET',`cricket_betting_markets?select=*&match_id=eq.${encodeURIComponent(String(req.params.matchId))}&limit=1`);
    await refreshAutomaticCricketMarket(matchRows[0],marketRows?.[0]||null);
    const result=await supabaseRequest<any>('POST','rpc/cricket_place_virtual_token_bet',{
      p_match_id:String(req.params.matchId),p_user_id:req.user!.id,p_selection:selection,p_side:side,p_stake:amount,p_idempotency_key:idempotencyKey
    });
    const wallet=await backendWalletService.getWalletByUserId(req.user!.id,UserRole.PLAYER);
    return res.status(201).json({...result,balance:wallet?.balance??null});
  }catch(error:any){return res.status(400).json({error:error.message||'CRICKET_BET_FAILED'});}
});
cricketRouter.get('/matches/:matchId/bets', authenticateJWT, async(req:AuthenticatedRequest,res)=>{
  try{
    const id=encodeURIComponent(String(req.params.matchId));
    const own=(req.user!.role===UserRole.OWNER||req.user!.role===UserRole.CRICKET_ADMIN)?'':`&user_id=eq.${encodeURIComponent(req.user!.id)}`;
    const rows=await supabaseRequest<any[]>('GET',`cricket_virtual_bets?select=id,match_id,user_id,selection,bet_side,odds,stake,liability,potential_return,status,created_at,settled_at&match_id=eq.${id}${own}&order=created_at.desc&limit=100`);
    return res.json({bets:rows||[]});
  }catch(error:any){return res.status(503).json({error:error.message||'CRICKET_BET_HISTORY_UNAVAILABLE'});}
});
cricketRouter.post('/matches/:matchId/settle', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req: AuthenticatedRequest, res) => {
  const outcome = String(req.body?.outcome || '').toUpperCase();
  if (!['A', 'B', 'VOID'].includes(outcome)) return res.status(400).json({ error: 'INVALID_CRICKET_BET_OUTCOME' });
  try {
    const result = await supabaseRequest<any>('POST', 'rpc/cricket_settle_virtual_token_bets', {
      p_match_id: String(req.params.matchId), p_outcome: outcome, p_actor_id: req.user!.id,
    });
    db.logAudit({
      actorId: req.user!.id, actorUsername: req.user!.username, actorRole: req.user!.role,
      action: 'CRICKET_MAIN_WALLET_BETS_SETTLED', targetType: 'CRICKET_MATCH',
      targetId: String(req.params.matchId), details: { outcome, ...result },
    });
    return res.json(result);
  } catch (error: any) {
    return res.status(400).json({ error: error.message || 'CRICKET_BET_SETTLEMENT_FAILED' });
  }
});
cricketRouter.post('/matches', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req: AuthenticatedRequest, res) => {
  const body=req.body||{};
  const teamA=String(body.teamA||'').trim(), teamB=String(body.teamB||'').trim();
  const format=String(body.format||'').toUpperCase(), matchCategory=String(body.matchCategory||'INTERNATIONAL').toUpperCase(), tournament=String(body.tournament||'').trim();
  const venue=String(body.venue||'').trim(), matchDate=String(body.matchDate||''), startTime=String(body.startTime||'');
  const oversLimit=Number(body.oversLimit);
  const squadA=Array.isArray(body.teamASquad)?body.teamASquad.map((v:any)=>String(v).trim()):[];
  const squadB=Array.isArray(body.teamBSquad)?body.teamBSquad.map((v:any)=>String(v).trim()):[];
  const validDate=/^\d{4}-\d{2}-\d{2}$/.test(matchDate)&&!Number.isNaN(Date.parse(matchDate+'T00:00:00Z'));
  const validTime=/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(startTime);
  const scheduledAt=new Date(matchDate+'T'+startTime+':00+05:30');
  const isUpcoming=Number.isFinite(scheduledAt.getTime())&&scheduledAt.getTime()>Date.now();
  const validSquad=(s:string[])=>s.length>=10&&s.length<=25&&s.every(v=>v.length>0&&v.length<=80)&&new Set(s.map(v=>v.toLowerCase())).size===s.length;
  if(!teamA||!teamB||teamA.length>80||teamB.length>80||teamA.toLowerCase()===teamB.toLowerCase()||
    !['T20','ODI','LEAGUE'].includes(format)||!['INTERNATIONAL','DOMESTIC'].includes(matchCategory)||tournament.length>120||venue.length>160||!validDate||!validTime||!isUpcoming||
    !Number.isInteger(oversLimit)||oversLimit<1||oversLimit>50||(format==='T20'&&oversLimit!==20)||(format==='ODI'&&oversLimit!==50)||
    !validSquad(squadA)||!validSquad(squadB)) {
    return res.status(400).json({error:'INVALID_CRICKET_MATCH',message:'Need future match details and 10–25 unique squad members for each team. Playing XI is selected when the match goes LIVE.'});
  }
  try {
    const id = randomUUID();
    const rows = await supabaseRequest<any[]>('POST', 'cricket_matches?select=*', {
      id, tournament, format, match_category:matchCategory, team_a: teamA, team_b: teamB, venue, match_date:matchDate, start_time:startTime, overs_limit:oversLimit,
      team_a_squad:squadA, team_b_squad:squadB, team_a_players:[], team_b_players:[],
      status: 'SCHEDULED', current_innings: 1, runs: 0, wickets: 0,
      legal_balls: 0, extras: 0, created_by: req.user!.id, updated_by: req.user!.id,
    }, 'return=representation');
    db.logAudit({ actorId:req.user!.id, actorUsername:req.user!.username, actorRole:req.user!.role,
      action:'CRICKET_MATCH_CREATED', targetType:'CRICKET_MATCH', targetId:id, details:{teamA,teamB,format,matchCategory,tournament,venue,matchDate,startTime,oversLimit,squadA:squadA.length,squadB:squadB.length} });
    return res.status(201).json({ match: publicMatch(rows[0]) });
  } catch (error: any) {
    return res.status(503).json({ error: error.message || 'CRICKET_MATCH_CREATE_FAILED' });
  }
});
cricketRouter.post('/matches/:matchId/deliveries', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req: AuthenticatedRequest, res) => {
  const body = req.body || {};
  const batterRuns = Number(body.batterRuns);
  const extras = Number(body.extras ?? 0);
  const extraType = String(body.extraType || 'NONE').toUpperCase();
  const wicketType = String(body.wicketType || '');
  if (!Number.isInteger(batterRuns) || !Number.isInteger(extras) || !Number.isInteger(body.isWicket ? 1 : 0)) {
    return res.status(400).json({ error: 'INVALID_DELIVERY_INPUT' });
  }
  try {
    const matchId=encodeURIComponent(String(req.params.matchId));
    const matches=await supabaseRequest<any[]>('GET','cricket_matches?select=id,team_a,team_b,team_a_players,team_b_players,batting_team,bowling_team,status&id=eq.'+matchId+'&limit=1');
    const match=matches?.[0];
    if(!match)return res.status(404).json({error:'CRICKET_MATCH_NOT_FOUND'});
    const battingPlayers=match.batting_team===match.team_a?(match.team_a_players||[]):(match.team_b_players||[]);
    const bowlingPlayers=match.bowling_team===match.team_a?(match.team_a_players||[]):(match.team_b_players||[]);
    const batter=String(body.batter||'').trim(), bowler=String(body.bowler||'').trim();
    const replacement=String(body.newBatter||'').trim();
    if(!battingPlayers.includes(batter)||!bowlingPlayers.includes(bowler)||(body.isWicket&&replacement&&!battingPlayers.includes(replacement)))return res.status(400).json({error:'CRICKET_PLAYER_NOT_IN_ACTIVE_XI'});
    const result = await supabaseRequest<any>('POST', 'rpc/cricket_record_delivery', {
      p_match_id: String(req.params.matchId), p_actor_id: req.user!.id,
      p_batter: String(body.batter || ''), p_bowler: String(body.bowler || ''),
      p_batter_runs: batterRuns, p_extras: extras, p_extra_type: extraType,
      p_is_wicket: Boolean(body.isWicket), p_wicket_type: wicketType,
      p_new_batter: Boolean(body.isWicket) ? String(body.newBatter || '') : '',
      p_dismissed_batter: Boolean(body.isWicket) ? String(body.dismissedBatter || body.batter || '') : '',
    });
    db.logAudit({ actorId:req.user!.id, actorUsername:req.user!.username, actorRole:req.user!.role,
      action:'CRICKET_DELIVERY_RECORDED', targetType:'CRICKET_MATCH', targetId:String(req.params.matchId),
      details:{batterRuns,extras,extraType,isWicket:Boolean(body.isWicket),deliveryId:result?.delivery_id} });
    return res.json({ match: publicMatch(result.match), deliveryId: result.delivery_id });
  } catch (error: any) {
    return res.status(400).json({ error: error.message || 'CRICKET_DELIVERY_FAILED' });
  }
});


cricketRouter.patch('/matches/:matchId/toss', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req: AuthenticatedRequest, res) => {
  const tossWinner=String(req.body?.tossWinner||'').trim();
  const tossDecision=String(req.body?.tossDecision||'').toUpperCase();
  if(!tossWinner||!['BAT','BOWL'].includes(tossDecision))return res.status(400).json({error:'INVALID_CRICKET_TOSS'});
  try{
    const id=encodeURIComponent(String(req.params.matchId));
    const current=await supabaseRequest<any[]>('GET','cricket_matches?select=id,team_a,team_b,status&id=eq.'+id+'&limit=1');
    if(!current?.[0])return res.status(404).json({error:'CRICKET_MATCH_NOT_FOUND'});
    const match=current[0];
    if(!['SCHEDULED','INNINGS_BREAK'].includes(match.status))return res.status(409).json({error:'CRICKET_TOSS_REPAIR_ONLY_AT_INNINGS_BREAK'});
    if(![match.team_a,match.team_b].includes(tossWinner))return res.status(400).json({error:'INVALID_CRICKET_TOSS_WINNER'});
    const other=tossWinner===match.team_a?match.team_b:match.team_a;
    const battingTeam=tossDecision==='BAT'?tossWinner:other;
    const bowlingTeam=battingTeam===match.team_a?match.team_b:match.team_a;
    const rows=await supabaseRequest<any[]>('PATCH','cricket_matches?id=eq.'+id+'&select=*',{toss_winner:tossWinner,toss_decision:tossDecision,batting_team:battingTeam,bowling_team:bowlingTeam,updated_by:req.user!.id,updated_at:new Date().toISOString()},'return=representation');
    db.logAudit({actorId:req.user!.id,actorUsername:req.user!.username,actorRole:req.user!.role,action:'CRICKET_TOSS_UPDATED',targetType:'CRICKET_MATCH',targetId:String(req.params.matchId),details:{tossWinner,tossDecision,battingTeam,bowlingTeam}});
    return res.json({match:publicMatch(rows[0])});
  }catch(error:any){return res.status(400).json({error:error.message||'CRICKET_TOSS_UPDATE_FAILED'});}
});

cricketRouter.patch('/matches/:matchId/status', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req: AuthenticatedRequest, res) => {
  const status = String(req.body?.status || '').toUpperCase();
  if (!['LIVE','INNINGS_BREAK','COMPLETED','ABANDONED'].includes(status)) return res.status(400).json({ error: 'INVALID_CRICKET_MATCH_STATUS' });
  try {
    const matchId = encodeURIComponent(String(req.params.matchId));
    const existingRows=await supabaseRequest<any[]>('GET','cricket_matches?select=*&id=eq.'+matchId+'&limit=1');
    const existing=existingRows?.[0];
    if(!existing)return res.status(404).json({error:'CRICKET_MATCH_NOT_FOUND'});
    const currentInnings=Number(req.body?.currentInnings??existing.current_innings);
    if(!Number.isInteger(currentInnings)||currentInnings<1||currentInnings>2)return res.status(400).json({error:'INVALID_CRICKET_INNINGS'});
    const startingSecondInnings=currentInnings===2&&(existing.status==='INNINGS_BREAK'||Number(existing.current_innings)===2);
    // Resolve the two innings teams as a strict pair. Toss is the canonical
    // source; persisted live team fields can be stale or accidentally identical
    // on older matches, so never trust them independently.
    const teamA=String(existing.team_a||'').trim();
    const teamB=String(existing.team_b||'').trim();
    const sameTeam=(left:any,right:string)=>String(left||'').trim().toLocaleLowerCase()===right.toLocaleLowerCase();
    const tossWinner=String(existing.toss_winner||'').trim();
    const tossDecision=String(existing.toss_decision||'').trim().toUpperCase();
    const tossWinnerIsA=!!teamA&&sameTeam(tossWinner,teamA);
    const tossWinnerIsB=!!teamB&&sameTeam(tossWinner,teamB);
    const tossBattingTeam=(tossWinnerIsA||tossWinnerIsB)&&['BAT','BOWL'].includes(tossDecision)
      ? (tossDecision==='BAT'?(tossWinnerIsA?teamA:teamB):(tossWinnerIsA?teamB:teamA))
      : null;
    const storedBatting=String(existing.batting_team||'').trim();
    const storedBattingTeam=sameTeam(storedBatting,teamA)?teamA:sameTeam(storedBatting,teamB)?teamB:null;
    const firstInningsBattingTeam=tossBattingTeam||storedBattingTeam;
    const firstInningsBowlingTeam=firstInningsBattingTeam
      ? (sameTeam(firstInningsBattingTeam,teamA)?teamB:teamA)
      : null;
    const battingTeam=startingSecondInnings?firstInningsBowlingTeam:firstInningsBattingTeam;
    const bowlingTeam=startingSecondInnings?firstInningsBattingTeam:firstInningsBowlingTeam;
    const squadA=existing.team_a_squad||existing.team_a_players||[];
    const squadB=existing.team_b_squad||existing.team_b_players||[];
    const teamAPlayers=Array.isArray(req.body?.teamAPlayers)?req.body.teamAPlayers.map((v:any)=>String(v).trim()):(existing.team_a_players||[]);
    const teamBPlayers=Array.isArray(req.body?.teamBPlayers)?req.body.teamBPlayers.map((v:any)=>String(v).trim()):(existing.team_b_players||[]);
    const validXI=(xi:string[],squad:string[])=>xi.length>=10&&xi.length<=25&&xi.every(v=>v&&v.length<=80&&squad.some((p:string)=>p.toLowerCase()===v.toLowerCase()))&&new Set(xi.map(v=>v.toLowerCase())).size===11;
    if(status==='LIVE'){
      // Both innings depend on the original toss and the exact Playing XIs
      // persisted when the first innings began. Never infer missing match data.
      if(!existing.toss_winner||!existing.toss_decision||!tossBattingTeam)return res.status(409).json({error:'CRICKET_TOSS_REQUIRED'});
      if(!battingTeam||!bowlingTeam)return res.status(409).json({error:'CRICKET_INNINGS_TEAMS_NOT_SET'});
      if(!validXI(teamAPlayers,squadA)||!validXI(teamBPlayers,squadB))return res.status(400).json({error:'CRICKET_PLAYING_XI_MUST_HAVE_10_TO_25_FROM_SQUAD'});
    }
    const battingPlayers=battingTeam===existing.team_a?teamAPlayers:teamBPlayers;
    const bowlingPlayers=bowlingTeam===existing.team_a?teamAPlayers:teamBPlayers;
    const striker=String(req.body?.striker||existing.striker||'').trim();
    const nonStriker=String(req.body?.nonStriker||existing.non_striker||'').trim();
    const openingBowler=String(req.body?.bowler||existing.current_bowler||'').trim();
    if(status==='LIVE'&&(!striker||!nonStriker||striker===nonStriker||!battingPlayers.includes(striker)||!battingPlayers.includes(nonStriker)||!openingBowler||!bowlingPlayers.includes(openingBowler)))return res.status(400).json({error:'INVALID_CRICKET_OPENING_PLAYERS'});
    const rows = await supabaseRequest<any[]>('PATCH', `cricket_matches?id=eq.${matchId}&select=*`, {
      status, updated_by:req.user!.id, updated_at:new Date().toISOString(),
      ...(req.body?.result ? { result:String(req.body.result).slice(0,240) } : {}),
      ...(req.body?.target !== undefined ? { target:Number(req.body.target) } : {}),
      ...(req.body?.currentInnings !== undefined ? { current_innings:currentInnings, runs:0, wickets:0, legal_balls:0, extras:0 } : {}),
      ...(req.body?.runs !== undefined ? { runs:Math.max(0,Math.min(1000,Number(req.body.runs))) } : {}),
      ...(req.body?.wickets !== undefined ? { wickets:Math.max(0,Math.min(10,Number(req.body.wickets))) } : {}),
      ...(req.body?.legalBalls !== undefined ? { legal_balls:Math.max(0,Math.min(5000,Number(req.body.legalBalls))) } : {}),
      ...(req.body?.extras !== undefined ? { extras:Math.max(0,Math.min(1000,Number(req.body.extras))) } : {}),
      ...(status==='LIVE' ? { team_a_players:teamAPlayers, team_b_players:teamBPlayers, batting_team:battingTeam, bowling_team:bowlingTeam, striker, non_striker:nonStriker, current_bowler:openingBowler } : {}),
    }, 'return=representation');
    if (!rows?.[0]) return res.status(404).json({ error:'CRICKET_MATCH_NOT_FOUND' });
    db.logAudit({ actorId:req.user!.id, actorUsername:req.user!.username, actorRole:req.user!.role,
      action:'CRICKET_MATCH_STATUS_UPDATED', targetType:'CRICKET_MATCH', targetId:String(req.params.matchId), details:{status,currentInnings,playingXI:{teamA:teamAPlayers.length,teamB:teamBPlayers.length}} });
    return res.json({ match:publicMatch(rows[0]) });
  } catch (error:any) {
    return res.status(400).json({ error:error.message || 'CRICKET_MATCH_STATUS_UPDATE_FAILED' });
  }
});
cricketRouter.post('/matches/:matchId/undo-last-delivery', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req: AuthenticatedRequest, res) => {
  try {
    const result = await supabaseRequest<any>('POST', 'rpc/cricket_undo_last_delivery', {
      p_match_id: String(req.params.matchId), p_actor_id: req.user!.id,
    });
    db.logAudit({ actorId:req.user!.id, actorUsername:req.user!.username, actorRole:req.user!.role,
      action:'CRICKET_DELIVERY_UNDONE', targetType:'CRICKET_MATCH', targetId:String(req.params.matchId),
      details:{deliveryId:result?.undone_delivery_id} });
    return res.json({ match:publicMatch(result.match), undoneDeliveryId:result.undone_delivery_id });
  } catch (error:any) {
    return res.status(400).json({ error:error.message || 'CRICKET_UNDO_FAILED' });
  }
});
