import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { authenticateJWT, requireRole, AuthenticatedRequest } from '../middleware/auth.middleware';
import { db } from '../db/storage';
import { parseSupabaseHttpsConfig } from '../db/supabase-https';
import { UserRole } from '../../../shared/src/types';
import { SYSTEM_WALLETS } from '../../../shared/src/constants';
import { backendWalletService } from '../services/wallet.service';
import { DEFAULT_MARKET_MARGIN_BPS, calculateScoreDrivenWinProbability, priceFancyMarket, priceStandardMarket, scoreDrivenFairOdds } from './odds-engine';
import { isProviderScoreLive } from './provider-live-status';
import { broadcastExchangeEvent } from '../services/realtime-ws.service';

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

function indiaDateKey(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

function cricketFeedFormat(formatValue: unknown, tournamentValue: unknown): string|null {
  const raw = String(formatValue || '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
  const label = `${raw} ${String(tournamentValue || '')}`.toUpperCase();
  if (/\bTEST\b|TEST MATCH|FIRST.?CLASS|MULTI.?DAY|FOUR.?DAY|RED.?BALL/.test(label)) return 'TEST';
  if (/T20|TWENTY20|BIG BASH|SUPER SMASH|INDIAN PREMIER LEAGUE/.test(label)) return 'T20';
  if (/ODI|LIST.?A|ONE.?DAY|VIJAY HAZARE/.test(label)) return 'ODI';
  if (/\bLEAGUE\b/.test(label)) return 'LEAGUE';
  return raw || null;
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
    inningsScores: Array.isArray(row.innings_scores) ? row.innings_scores : [],
    result: row.result, battingTeam: row.batting_team, bowlingTeam: row.bowling_team,
    tossWinner: row.toss_winner, tossDecision: row.toss_decision,
    striker: row.striker, nonStriker: row.non_striker, currentBowler: row.current_bowler,
    updatedAt: row.updated_at,
  };
}


/**
 * Reprice only markets explicitly initialized by an admin.
 * Match Odds and Bookmaker share a score-derived fair probability, but retain
 * independent margins and their existing Back/Lay spread. Toss and Fancy remain manual.
 */
async function refreshScoreDrivenMarketOdds(match:any, actorId:string):Promise<boolean> {
  if(!match||String(match.status).toUpperCase()!=='LIVE')return false;
  const snapshot={
    status:String(match.status||'').toUpperCase(),format:String(match.format||'T20'),oversLimit:Number(match.overs_limit),
    currentInnings:Number(match.current_innings),runs:Number(match.runs),
    wickets:Number(match.wickets),legalBalls:Number(match.legal_balls),
    target:match.target===null||match.target===undefined?null:Number(match.target),
    battingTeam:String(match.batting_team||''),bowlingTeam:String(match.bowling_team||''),
    teamA:String(match.team_a||''),teamB:String(match.team_b||''),
  };
  const probabilityA=calculateScoreDrivenWinProbability(snapshot);
  const generated=scoreDrivenFairOdds(probabilityA);
  const matchId=encodeURIComponent(String(match.id));
  const [pricingRows,marketRows]=await Promise.all([
    supabaseRequest<any[]>('GET',`cricket_market_pricing?select=market_type,margin_bps,fair_odds&match_id=eq.${matchId}&market_type=in.(MATCH_ODDS,BOOKMAKER)`),
    supabaseRequest<any[]>('GET',`cricket_betting_markets?select=*&match_id=eq.${matchId}&limit=1`)
  ]);
  const market=marketRows?.[0]||{};
  let updated=false;
  for(const row of (pricingRows||[])){
    const marketType=String(row.market_type||'').toUpperCase();
    if(!['MATCH_ODDS','BOOKMAKER'].includes(marketType))continue;
    const previous=row.fair_odds&&typeof row.fair_odds==='object'?row.fair_odds:{};
    const spreadA=Math.max(0,Number(previous.layA??generated.backA+0.02)-Number(previous.backA??generated.backA));
    const spreadB=Math.max(0,Number(previous.layB??generated.backB+0.02)-Number(previous.backB??generated.backB));
    const fairOdds={backA:generated.backA,layA:Math.round((generated.backA+spreadA)*100)/100,
      backB:generated.backB,layB:Math.round((generated.backB+spreadB)*100)/100};
    const marginBps=Number.isInteger(Number(row.margin_bps))?Number(row.margin_bps):DEFAULT_MARKET_MARGIN_BPS;
    const effective=priceStandardMarket(fairOdds,marginBps);
    const bettingOpen=marketType==='BOOKMAKER'?market.bookmaker_betting_open===true:market.betting_open===true;
    await supabaseRequest<any>('POST','rpc/cricket_set_score_driven_market_priced',{
      p_match_id:String(match.id),p_market_type:marketType,
      p_back_odds_a:effective.backA,p_lay_odds_a:effective.layA,
      p_back_odds_b:effective.backB,p_lay_odds_b:effective.layB,
      p_betting_open:bettingOpen,p_actor_id:actorId,p_margin_bps:marginBps,
      p_fair_odds:fairOdds,p_effective_odds:effective,p_score_snapshot:snapshot
    });
    updated=true;
  }
  // Keep the score-derived fair value separate from executable Back/Lay quotes.
  try{
    const exchangeMarkets=await supabaseRequest<any[]>('GET',
      `exchange_markets?select=id&sport=eq.CRICKET&event_id=eq.${matchId}&market_type=eq.MATCH_ODDS&limit=1`);
    if(exchangeMarkets?.[0]?.id){
      const scoreUpdatedAt=match.updated_at?new Date(match.updated_at):new Date();
      const updatedAt=Number.isNaN(scoreUpdatedAt.getTime())?new Date().toISOString():scoreUpdatedAt.toISOString();
      const fairUpdate=await supabaseRequest<any>('POST','rpc/exchange_update_fair_odds',{
        p_market_id:String(exchangeMarkets[0].id),p_probability_a:probabilityA,
        p_fair_odds_a:generated.backA,p_fair_odds_b:generated.backB,
        p_score_snapshot:snapshot,p_updated_at:updatedAt
      });
      if(fairUpdate?.staleUpdateIgnored!==true){
        broadcastExchangeEvent(String(exchangeMarkets[0].id),{
          type:'exchange:update',event:'FAIR_ODDS_UPDATED',sequence:fairUpdate?.sequence??null,
          fairOdds:{probabilityA,fairOddsA:generated.backA,fairOddsB:generated.backB},scoreSnapshot:snapshot,serverTime:Date.now()
        });
      }
    }
  }catch(error:any){
    console.error('Exchange fair-odds update failed:',error?.message||String(error));
  }
  return updated;
}


// Cricket Admin identities authenticate through the standard username/password login.

cricketRouter.get('/fixtures', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req, res) => {
  const fromDate = String(req.query.from_date || '').trim();
  const month = String(req.query.month || new Date().toISOString().slice(0,7));
  const validDate = (value:string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value + 'T00:00:00Z'));
  if (fromDate && !validDate(fromDate)) return res.status(400).json({ error:'INVALID_FIXTURE_FROM_DATE' });
  if (!fromDate && !/^\d{4}-\d{2}$/.test(month)) return res.status(400).json({ error:'INVALID_FIXTURE_MONTH' });
  const [year, monthNumber] = month.split('-').map(Number);
  if (!fromDate && (monthNumber < 1 || monthNumber > 12)) return res.status(400).json({ error:'INVALID_FIXTURE_MONTH' });
  const monthStart = `${month}-01`;
  const monthEnd = new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0,10);
  try {
    const filter = fromDate
      ? `match_date=gte.${fromDate}&source_name=eq.blacff07%2Fcricket-api&status=eq.SCHEDULED&order=match_date.asc,start_time.asc&limit=1000`
      : `match_date=gte.${monthStart}&match_date=lt.${monthEnd}&source_name=eq.blacff07%2Fcricket-api&status=eq.SCHEDULED&order=match_date.asc,start_time.asc&limit=500`;
    const rows = await supabaseRequest<any[]>('GET', `cricket_fixtures?select=*&${filter}`);
    const fixtures = (rows || []).map((row:any) => ({
        id:row.fixture_key, tournament:row.tournament, category:row.category, format:row.format,
        teamA:row.team_a, teamB:row.team_b, matchDate:row.match_date, endDate:row.end_date,
        startTime:row.start_time, timeZone:row.time_zone, venue:row.venue,
        sourceName:row.source_name, sourceUrl:row.source_url, status:row.status,
      }));
    return res.json({ fixtures, fromDate: fromDate || monthStart });
  } catch (error:any) {
    return res.status(503).json({ error:error.message || 'CRICKET_FIXTURES_UNAVAILABLE' });
  }
});

cricketRouter.get('/provider-live-scores', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (_req, res) => {
  try {
    const rows = await supabaseRequest<any[]>('GET',
      'cricket_provider_live_scores?select=external_match_id,source_name,source_url,tournament,format,team_a,team_b,match_date,venue,status,score_text,runs,wickets,overs,legal_balls,run_rate,target,current_innings,batting_team,bowling_team,scorecard_available,scorecard_message,scorecard_status,last_synced_at&status=in.(LIVE,COMPLETED)&order=last_synced_at.desc&limit=30');
    return res.json({ matches: (rows || []).map((row:any) => ({
      id: row.external_match_id, sourceName: row.source_name, sourceUrl: row.source_url,
      tournament: row.tournament, format: row.format, teamA: row.team_a, teamB: row.team_b,
      matchDate: row.match_date, venue: row.venue, status: row.status,
      scoreText: row.score_text, runs: row.runs, wickets: row.wickets, overs: row.overs,
      legalBalls: row.legal_balls, runRate: row.run_rate, target: row.target,
      currentInnings: row.current_innings, battingTeam: row.batting_team, bowlingTeam: row.bowling_team,
      scorecardAvailable: row.scorecard_available, scorecardMessage: row.scorecard_message,
      scorecardStatus: row.scorecard_status, updatedAt: row.last_synced_at,
    })) });
  } catch (error:any) {
    return res.status(503).json({ error: error.message || 'CRICKET_PROVIDER_LIVE_SCORES_UNAVAILABLE' });
  }
});


// Cricket Admin-only feed: provider fixtures/scores are not exposed in the player match list.
cricketRouter.get('/admin-feed', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (_req, res) => {
  try {
    const today = indiaDateKey();
    const [fixtures, liveRows, existingRows] = await Promise.all([
      supabaseRequest<any[]>('GET', `cricket_fixtures?select=fixture_key,tournament,category,format,team_a,team_b,match_date,start_time,venue,status&source_name=eq.blacff07%2Fcricket-api&match_date=gte.${today}&status=eq.SCHEDULED&order=match_date.asc,start_time.asc&limit=1000`),
      supabaseRequest<any[]>('GET', 'cricket_provider_live_scores?select=external_match_id,tournament,format,team_a,team_b,match_date,venue,status,score_text,overs,batting_team,bowling_team,runs,wickets,legal_balls,current_innings,target,last_synced_at&status=in.(LIVE,IN_PROGRESS,INNINGS_BREAK,UNKNOWN)&order=last_synced_at.desc&limit=200'),
      supabaseRequest<any[]>('GET', 'cricket_matches?select=id&limit=1000'),
    ]);
    const createdIds = new Set((existingRows || []).map((row:any) => String(row.id)));
    // Some provider feeds keep status UNKNOWN even while the score is actively advancing.
    // Only promote those rows when there is score evidence and a fresh provider sync.
    const activeLiveRows = (liveRows || []).filter((row:any) => isProviderScoreLive(row));
    const liveByKey = new Map<string, any>(activeLiveRows.map((row:any) => [`blacff07-${row.external_match_id}`, { ...row, status:'LIVE' }] as const));
    const output = new Map<string, any>();
    for (const fixture of fixtures || []) {
      const key = String(fixture.fixture_key || '');
      const live:any = liveByKey.get(key);
      const format = cricketFeedFormat(fixture.format, fixture.tournament);
      if (!key || !format) continue;
      const id = key.slice('blacff07-'.length);
      output.set(key, {
        fixtureKey:key, tournament:fixture.tournament, format, matchCategory:['DOMESTIC','LEAGUE'].includes(String(fixture.category || '').toUpperCase())?'DOMESTIC':'INTERNATIONAL',
        teamA:fixture.team_a, teamB:fixture.team_b, venue:fixture.venue, matchDate:fixture.match_date,
        startTime:fixture.start_time, status:live?'LIVE':'UPCOMING', scoreText:live?.score_text || null,
        overs:live?.overs || null, battingTeam:live?.batting_team || null, updatedAt:live?.last_synced_at || null, created:createdIds.has(id), matchId:createdIds.has(id)?id:null,
        oversLimit:format==='ODI'?50:/^(T20|LEAGUE)$/.test(format)?20:null,
      });
    }
    for (const live of activeLiveRows) {
      const key = `blacff07-${live.external_match_id}`;
      if (output.has(key)) continue;
      const format = cricketFeedFormat(live.format, live.tournament);
      if (!format) continue;
      const id = String(live.external_match_id);
      output.set(key, {
        fixtureKey:key, tournament:live.tournament || 'Cricket', format, matchCategory:'INTERNATIONAL',
        teamA:live.team_a, teamB:live.team_b, venue:live.venue || 'To be confirmed',
        matchDate:live.match_date || '', startTime:null, updatedAt:live.last_synced_at || null, status:'LIVE', scoreText:live.score_text || null,
        overs:live.overs || null, battingTeam:live.batting_team || null, created:createdIds.has(id), matchId:createdIds.has(id)?id:null,
        oversLimit:format==='ODI'?50:/^(T20|LEAGUE)$/.test(format)?20:null,
      });
    }
    return res.json({ matches:[...output.values()] });
  } catch (error:any) {
    return res.status(503).json({ error:error.message || 'CRICKET_ADMIN_FEED_UNAVAILABLE' });
  }
});

cricketRouter.post('/matches/from-feed', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req:AuthenticatedRequest, res) => {
  const fixtureKey = String(req.body?.fixtureKey || '').trim();
  if (!/^blacff07-[A-Za-z0-9_-]{1,80}$/.test(fixtureKey)) return res.status(400).json({error:'INVALID_CRICKET_FEED_FIXTURE'});
  const id = fixtureKey.slice('blacff07-'.length);
  try {
    const existing = await supabaseRequest<any[]>('GET', `cricket_matches?select=*&id=eq.${encodeURIComponent(id)}&limit=1`);
    if (existing?.[0]) return res.json({match:publicMatch(existing[0]), alreadyCreated:true});
    const externalId = fixtureKey.slice('blacff07-'.length);
    const [fixtureRows, liveRows] = await Promise.all([
      supabaseRequest<any[]>('GET', `cricket_fixtures?select=*&fixture_key=eq.${encodeURIComponent(fixtureKey)}&limit=1`),
      supabaseRequest<any[]>('GET', `cricket_provider_live_scores?select=*&external_match_id=eq.${encodeURIComponent(externalId)}&limit=1`),
    ]);
    const fixture = fixtureRows?.[0] || null;
    const live = liveRows?.[0] || null;
    if (!fixture && !live) return res.status(404).json({error:'CRICKET_FEED_MATCH_NOT_FOUND'});
    const teamA = String(fixture?.team_a || live?.team_a || '').trim();
    const teamB = String(fixture?.team_b || live?.team_b || '').trim();
    if (!teamA || !teamB || teamA.toLowerCase()===teamB.toLowerCase()) return res.status(400).json({error:'CRICKET_FEED_TEAMS_INVALID'});
    const tournament = String(fixture?.tournament || live?.tournament || 'Cricket').slice(0,120);
    const format = cricketFeedFormat(fixture?.format || live?.format, tournament);
    if (!format || !['T20','ODI','LEAGUE'].includes(format)) return res.status(400).json({error:'CRICKET_FORMAT_NOT_SUPPORTED_FOR_PLAYER_SCORING'});
    const matchDate = fixture?.match_date || live?.match_date || indiaDateKey();
    const isLive = String(live?.status || '').toUpperCase()==='LIVE';
    const batting = String(live?.batting_team || '').trim();
    const bowling = String(live?.bowling_team || '').trim();
    const validBatting = [teamA,teamB].includes(batting) ? batting : (isLive ? teamA : null);
    const validBowling = [teamA,teamB].includes(bowling) && bowling!==validBatting ? bowling : (isLive ? (validBatting===teamA?teamB:teamA) : null);
    const row = {
      id, source_name:'blacff07/cricket-api', external_match_id:externalId, tournament, format, match_category:['DOMESTIC','LEAGUE'].includes(String(fixture?.category || '').toUpperCase())?'DOMESTIC':'INTERNATIONAL',
      team_a:teamA, team_b:teamB, venue:String(fixture?.venue || live?.venue || 'To be confirmed').slice(0,160),
      match_date:matchDate, start_time:fixture?.start_time || null, overs_limit:format==='ODI'?50:20,
      team_a_squad:[], team_b_squad:[], team_a_players:[], team_b_players:[],
      status:isLive?'LIVE':'SCHEDULED', current_innings:Number(live?.current_innings) || 1,
      runs:Number.isInteger(Number(live?.runs))?Number(live.runs):0,
      wickets:Number.isInteger(Number(live?.wickets))?Number(live.wickets):0,
      legal_balls:Number.isInteger(Number(live?.legal_balls))?Number(live.legal_balls):0,
      extras:0, target:live?.target!==null&&live?.target!==undefined&&Number.isInteger(Number(live.target))&&Number(live.target)>0?Number(live.target):null,
      batting_team:validBatting, bowling_team:validBowling,
      innings_scores:Array.isArray(live?.innings_scores)?live.innings_scores:[],
      created_by:req.user!.id, updated_by:req.user!.id,
    };
    const saved = await supabaseRequest<any[]>('POST','cricket_matches?select=*',row,'return=representation');
    db.logAudit({actorId:req.user!.id,actorUsername:req.user!.username,actorRole:req.user!.role,
      action:'CRICKET_FEED_MATCH_CREATED',targetType:'CRICKET_MATCH',targetId:id,
      details:{fixtureKey,teamA,teamB,format,status:row.status}});
    return res.status(201).json({match:publicMatch(saved[0]),alreadyCreated:false});
  } catch (error:any) {
    if (Number(error?.status)===409) {
      const existing = await supabaseRequest<any[]>('GET', `cricket_matches?select=*&id=eq.${encodeURIComponent(id)}&limit=1`);
      if (existing?.[0]) return res.json({match:publicMatch(existing[0]),alreadyCreated:true});
    }
    return res.status(503).json({error:error.message || 'CRICKET_FEED_MATCH_CREATE_FAILED'});
  }
});

async function autoPublishProviderLiveMatches(): Promise<void> {
  const providerRows = await supabaseRequest<any[]>('GET',
    'cricket_provider_live_scores?select=external_match_id,tournament,format,team_a,team_b,match_date,venue,status,score_text,runs,wickets,overs,legal_balls,target,current_innings,batting_team,bowling_team,last_synced_at&status=in.(LIVE,IN_PROGRESS,INNINGS_BREAK,UNKNOWN)&order=last_synced_at.desc&limit=200');
  const activeRows = (providerRows || []).filter((row:any) => isProviderScoreLive(row));
  for (const live of activeRows) {
    const id = String(live.external_match_id || '').trim();
    const teamA = String(live.team_a || '').trim();
    const teamB = String(live.team_b || '').trim();
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id) || !teamA || !teamB || teamA.toLowerCase() === teamB.toLowerCase()) continue;
    const format = cricketFeedFormat(live.format, live.tournament);
    if (!format) continue;
    const status = String(live.status || '').toUpperCase() === 'INNINGS_BREAK' ? 'INNINGS_BREAK' : 'LIVE';
    const runsFromText = String(live.score_text || '').match(/^(\d+)\s*\/\s*(\d+)/);
    const runs = Number.isInteger(Number(live.runs)) ? Number(live.runs) : runsFromText ? Number(runsFromText[1]) : 0;
    const wickets = Number.isInteger(Number(live.wickets)) ? Number(live.wickets) : runsFromText ? Number(runsFromText[2]) : 0;
    const existing = await supabaseRequest<any[]>('GET',
      `cricket_matches?select=id,source_name&id=eq.${encodeURIComponent(id)}&limit=1`);
    const scorePatch = {
      status, runs, wickets,
      legal_balls: Number.isInteger(Number(live.legal_balls)) ? Number(live.legal_balls) : 0,
      current_innings: Number(live.current_innings) || 1,
      target: live.target !== null && live.target !== undefined && Number.isInteger(Number(live.target)) ? Number(live.target) : null,
      batting_team: live.batting_team || null, bowling_team: live.bowling_team || null,
      updated_at: live.last_synced_at || new Date().toISOString(),
    };
    if (existing?.[0]) {
      // Only provider-owned matches receive provider score updates; admin-created matches remain untouched.
      if (existing[0].source_name === 'blacff07/cricket-api') {
        await supabaseRequest<any[]>('PATCH',
          `cricket_matches?id=eq.${encodeURIComponent(id)}&source_name=eq.blacff07%2Fcricket-api`,
          scorePatch, 'return=minimal');
      }
      continue;
    }
    await supabaseRequest<any[]>('POST', 'cricket_matches?on_conflict=id', {
      id, source_name: 'blacff07/cricket-api', external_match_id: id,
      tournament: String(live.tournament || 'Cricket').slice(0,120), format,
      match_category: 'INTERNATIONAL', team_a: teamA, team_b: teamB,
      venue: String(live.venue || 'To be confirmed').slice(0,160),
      match_date: live.match_date || indiaDateKey(), start_time: null,
      // 0 means no fixed limited-overs cap (Test/multi-day/unknown formats); the DB column is NOT NULL.
      overs_limit: format === 'ODI' ? 50 : format === 'T20' || format === 'LEAGUE' ? 20 : 0,
      team_a_squad: [], team_b_squad: [], team_a_players: [], team_b_players: [],
      ...scorePatch, extras: 0, innings_scores: [],
      created_by: 'system:cricket-api', updated_by: 'system:cricket-api',
    }, 'resolution=ignore-duplicates,return=minimal');
  }
}

async function autoPublishPlayerWindowFixtures(): Promise<void> {
  const now = Date.now();
  const end = now + 24 * 60 * 60 * 1000;
  const today = indiaDateKey();
  const tomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' })
    .format(new Date(end));
  const fixtures = await supabaseRequest<any[]>('GET',
    `cricket_fixtures?select=*&source_name=eq.blacff07%2Fcricket-api&status=eq.SCHEDULED&match_date=gte.${today}&match_date=lte.${tomorrow}&order=match_date.asc,start_time.asc&limit=1000`);
  const rows: any[] = [];
  for (const fixture of fixtures || []) {
    const format = cricketFeedFormat(fixture.format, fixture.tournament);
    if (!format) continue;
    const teamA = String(fixture.team_a || '').trim();
    const teamB = String(fixture.team_b || '').trim();
    if (!teamA || !teamB || teamA.toLowerCase() === teamB.toLowerCase()) continue;
    const date = String(fixture.match_date || '');
    const rawTime = String(fixture.start_time || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !rawTime) continue;
    const startsAt = /T/.test(rawTime)
      ? Date.parse(rawTime)
      : Date.parse(`${date}T${rawTime.slice(0,8)}+05:30`);
    if (!Number.isFinite(startsAt) || startsAt < now || startsAt > end) continue;
    const externalId = String(fixture.external_match_id || String(fixture.fixture_key || '').slice('blacff07-'.length));
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(externalId)) continue;
    const row = {
      id: externalId, source_name: 'blacff07/cricket-api', external_match_id: externalId,
      tournament: String(fixture.tournament || 'Cricket').slice(0,120), format,
      match_category: ['DOMESTIC','LEAGUE'].includes(String(fixture.category || '').toUpperCase()) ? 'DOMESTIC' : 'INTERNATIONAL',
      team_a: teamA, team_b: teamB, venue: String(fixture.venue || 'To be confirmed').slice(0,160),
      match_date: date, start_time: rawTime,
      overs_limit: format === 'ODI' ? 50 : format === 'T20' ? 20 : format === 'LEAGUE' ? 20 : 0,
      team_a_squad: [], team_b_squad: [], team_a_players: [], team_b_players: [],
      status: 'SCHEDULED', current_innings: 1, runs: 0, wickets: 0, legal_balls: 0,
      extras: 0, target: null, batting_team: null, bowling_team: null, innings_scores: [],
      created_by: 'system:cricket-api', updated_by: 'system:cricket-api',
    };
    rows.push(row);
  }
  if (rows.length) {
    await supabaseRequest<any[]>('POST', 'cricket_matches?on_conflict=id', rows,
      'resolution=ignore-duplicates,return=minimal');
  }
}

cricketRouter.get('/matches', async (_req, res) => {
  try {
    await autoPublishPlayerWindowFixtures();
    await autoPublishProviderLiveMatches();
    const rows = await supabaseRequest<any[]>('GET', 'cricket_matches?select=*&order=match_date.asc,start_time.asc&limit=1000');
    const now = Date.now();
    const end = now + 24 * 60 * 60 * 1000;
    const visible = (Array.isArray(rows) ? rows : []).filter((row:any) => {
      const status = String(row.status || '').toUpperCase();
      if (['LIVE','INNINGS_BREAK'].includes(status)) return true;
      if (status !== 'SCHEDULED' || !row.match_date || !row.start_time) return false;
      const rawTime = String(row.start_time).trim();
      const startsAt = /T/.test(rawTime) ? Date.parse(rawTime) :
        Date.parse(`${row.match_date}T${rawTime.slice(0,8)}+05:30`);
      return Number.isFinite(startsAt) && startsAt >= now && startsAt <= end;
    });
    return res.json({ matches: visible.map(publicMatch), playerWindowHours: 24 });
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
    const [matches,markets,pricing]=await Promise.all([
      supabaseRequest<any[]>('GET',`cricket_matches?select=*&id=eq.${id}&limit=1`),
      supabaseRequest<any[]>('GET',`cricket_betting_markets?select=*&match_id=eq.${id}&limit=1`),
      supabaseRequest<any[]>('GET',`cricket_market_pricing?select=market_type,margin_bps,fair_odds,effective_odds,pricing_mode,score_snapshot,updated_at&match_id=eq.${id}`)
    ]);
    if(!matches?.[0])return res.status(404).json({error:'CRICKET_MATCH_NOT_FOUND'});
    return res.json({match:publicMatch(matches[0]),market:markets?.[0]||null,pricing:pricing||[]});
  }catch(error:any){return res.status(503).json({error:error.message||'CRICKET_MARKET_UNAVAILABLE'});}
});
cricketRouter.patch('/matches/:matchId/market', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async(req:AuthenticatedRequest,res)=>{
  const marketType=String(req.body?.marketType||'MATCH_ODDS').toUpperCase();
  const marginPct=Number(req.body?.marginPercent ?? (DEFAULT_MARKET_MARGIN_BPS/100));
  if(!Number.isFinite(marginPct)||marginPct<0||marginPct>10||Math.abs(marginPct*100-Math.round(marginPct*100))>1e-8)
    return res.status(400).json({error:'INVALID_MARKET_MARGIN_PERCENT'});
  const marginBps=Math.round(marginPct*100);
  const bettingOpen=req.body?.bettingOpen===true;
  const fancyTypes=['FANCY_6_OVERS','FANCY_10_OVERS','FANCY_15_OVERS','FANCY_20_OVERS'];
  try{
    if(fancyTypes.includes(marketType)){
      const scoreLine=Number(req.body?.scoreLine),fairYes=Number(req.body?.yesOdds),fairNo=Number(req.body?.noOdds),innings=Number(req.body?.innings);
      if(!Number.isFinite(scoreLine)||scoreLine<0||scoreLine>100000||![1,2].includes(innings))
        return res.status(400).json({error:'INVALID_CRICKET_FANCY_SETTINGS'});
      const effective=priceFancyMarket({yes:fairYes,no:fairNo},marginBps);
      const fairOdds={yes:fairYes,no:fairNo};
      const effectiveOdds={yes:effective.yes,no:effective.no};
      const result=await supabaseRequest<any>('POST','rpc/cricket_set_fancy_market_v2_priced',{
        p_match_id:String(req.params.matchId),p_market_type:marketType,p_score_line:scoreLine,
        p_yes_odds:effective.yes,p_no_odds:effective.no,p_innings:innings,p_betting_open:bettingOpen,
        p_actor_id:req.user!.id,p_margin_bps:marginBps,p_fair_odds:fairOdds,p_effective_odds:effectiveOdds
      });
      return res.json({...result,marginBps,effectiveOdds});
    }
    const fair={backA:Number(req.body?.backOddsA),layA:Number(req.body?.layOddsA),backB:Number(req.body?.backOddsB),layB:Number(req.body?.layOddsB)};
    if(!['MATCH_ODDS','BOOKMAKER','TOSS'].includes(marketType))
      return res.status(400).json({error:'INVALID_CRICKET_MARKET_TYPE'});
    const effective=priceStandardMarket(fair,marginBps);
    const fairOdds={...fair};
    const effectiveOdds={...effective};
    const result=await supabaseRequest<any>('POST','rpc/cricket_set_manual_market_priced',{
      p_match_id:String(req.params.matchId),p_market_type:marketType,p_back_odds_a:effective.backA,p_lay_odds_a:effective.layA,
      p_back_odds_b:effective.backB,p_lay_odds_b:effective.layB,p_betting_open:bettingOpen,p_actor_id:req.user!.id,
      p_margin_bps:marginBps,p_fair_odds:fairOdds,p_effective_odds:effectiveOdds
    });
    let exchangeMarket=null;
    if(marketType==='MATCH_ODDS'){
      const matchRows=await supabaseRequest<any[]>('GET',
        `cricket_matches?select=id,status& id=eq.${encodeURIComponent(String(req.params.matchId))}&limit=1`.replace('& id=','&id='));
      const match=matchRows?.[0];
      if(!match)return res.status(404).json({error:'CRICKET_MATCH_NOT_FOUND'});
      const exchangeEnabled=bettingOpen&&['SCHEDULED','LIVE','INNINGS_BREAK'].includes(String(match.status).toUpperCase());
      const existing=await supabaseRequest<any[]>('GET',
        `exchange_markets?select=id&sport=eq.CRICKET&event_id=eq.${encodeURIComponent(String(match.id))}&market_type=eq.MATCH_ODDS&limit=1`);
      const exchangePayload={...(existing?.[0]?.id?{}:{id:randomUUID()}),sport:'CRICKET',event_id:String(match.id),market_type:'MATCH_ODDS',selection_a:'A',selection_b:'B',
        status:'SUSPENDED',enabled:false,event_status:String(match.status||'SCHEDULED').toUpperCase(),
        max_order_stake:'10000000',max_market_liability:'50000000',created_by:req.user!.id,updated_at:new Date().toISOString()};
      const saved=existing?.[0]?.id
        ? await supabaseRequest<any[]>('PATCH',`exchange_markets?id=eq.${encodeURIComponent(String(existing[0].id))}&select=*`,exchangePayload,'return=representation')
        : await supabaseRequest<any[]>('POST','exchange_markets?select=*',exchangePayload,'return=representation');
      exchangeMarket=saved?.[0]||null;
      if(exchangeMarket?.id){
        exchangeMarket=await supabaseRequest<any>('POST','rpc/exchange_configure_market',{
          p_market_id:String(exchangeMarket.id),p_enabled:exchangeEnabled,
          p_status:exchangeEnabled&&!['LIVE','INNINGS_BREAK'].includes(String(match.status).toUpperCase())?'OPEN':'SUSPENDED',
          p_actor_id:req.user!.id
        });
      }
    }
    return res.json({...result,marginBps,effectiveOdds,exchangeMarket});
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
    const marketType=String(req.body?.marketType||'').trim().toUpperCase();
    if(!['MATCH_ODDS','BOOKMAKER','TOSS','FANCY_6_OVERS','FANCY_10_OVERS','FANCY_15_OVERS','FANCY_20_OVERS'].includes(marketType))return res.status(400).json({error:'INVALID_OR_MISSING_CRICKET_MARKET_TYPE'});
    if(marketType==='MATCH_ODDS')return res.status(409).json({error:'MATCH_ODDS_USE_HYBRID_EXCHANGE_ENGINE'});
    const result=await supabaseRequest<any>('POST','rpc/cricket_place_virtual_token_bet',{
      p_match_id:String(req.params.matchId),p_user_id:req.user!.id,p_selection:selection,p_side:side,p_stake:amount,p_idempotency_key:idempotencyKey,p_market_type:marketType
    });
    const savedMarketType=String(result?.bet?.market_type||result?.marketType||'').toUpperCase();
    if(savedMarketType!==marketType)return res.status(500).json({error:'CRICKET_MARKET_TYPE_PERSISTENCE_MISMATCH',requestedMarketType:marketType,savedMarketType:savedMarketType||null});
    const wallet=await backendWalletService.getWalletByUserId(req.user!.id,UserRole.PLAYER);
    return res.status(201).json({...result,balance:wallet?.balance??null});
  }catch(error:any){return res.status(400).json({error:error.message||'CRICKET_BET_FAILED'});}
});
cricketRouter.get('/matches/:matchId/bets', authenticateJWT, async(req:AuthenticatedRequest,res)=>{
  try{
    const id=encodeURIComponent(String(req.params.matchId));
    const own=(req.user!.role===UserRole.OWNER||req.user!.role===UserRole.CRICKET_ADMIN)?'':`&user_id=eq.${encodeURIComponent(req.user!.id)}`;
    const rows=await supabaseRequest<any[]>('GET',`cricket_virtual_bets?select=id,match_id,user_id,selection,bet_side,market_type,odds,stake,liability,potential_return,status,created_at,settled_at&match_id=eq.${id}${own}&order=created_at.desc&limit=100`);
    return res.json({bets:rows||[]});
  }catch(error:any){return res.status(503).json({error:error.message||'CRICKET_BET_HISTORY_UNAVAILABLE'});}
});
cricketRouter.post('/matches/:matchId/settle', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req: AuthenticatedRequest, res) => {
  const outcome=String(req.body?.outcome||'').toUpperCase();
  const marketType=String(req.body?.marketType||'MATCH_ODDS').toUpperCase();
  if(!['A','B','VOID'].includes(outcome)||!['MATCH_ODDS','BOOKMAKER','TOSS','FANCY_6_OVERS','FANCY_10_OVERS','FANCY_15_OVERS','FANCY_20_OVERS'].includes(marketType))return res.status(400).json({error:'INVALID_CRICKET_BET_OUTCOME'});
  try{
    // Settle pre-exchange legacy bets through the market-type adapter first.
    // New Match Odds exchange orders are settled independently from their matched escrow.
    const result=await supabaseRequest<any>('POST','rpc/cricket_settle_virtual_token_bets',{
      p_match_id:String(req.params.matchId),p_market_type:marketType,p_outcome:outcome,p_actor_id:req.user!.id
    });
    let exchangeSettlement=null;
    if(marketType==='MATCH_ODDS'){
      const exchangeMarkets=await supabaseRequest<any[]>('GET',
        `exchange_markets?select=id&sport=eq.CRICKET&event_id=eq.${encodeURIComponent(String(req.params.matchId))}&market_type=eq.MATCH_ODDS&limit=1`);
      const exchangeMarketId=exchangeMarkets?.[0]?.id;
      if(exchangeMarketId){
        exchangeSettlement=await supabaseRequest<any>('POST','rpc/exchange_settle_market',{
          p_market_id:String(exchangeMarketId),p_outcome:outcome,p_actor_id:req.user!.id,
          p_idempotency_key:`CRICKET_EXCHANGE_SETTLE_${String(req.params.matchId)}_${outcome}`
        });
        broadcastExchangeEvent(String(exchangeMarketId),{
          type:'exchange:update',event:'MARKET_SETTLED',sequence:null,outcome,settlement:exchangeSettlement,serverTime:Date.now()
        });
      }
    }
    db.logAudit({actorId:req.user!.id,actorUsername:req.user!.username,actorRole:req.user!.role,
      action:'CRICKET_MARKET_BETS_SETTLED',targetType:'CRICKET_MATCH',targetId:String(req.params.matchId),details:{marketType,outcome,...result,exchangeSettlement}});
    return res.json({...result,exchangeSettlement});
  }catch(error:any){return res.status(400).json({error:error.message||'CRICKET_BET_SETTLEMENT_FAILED'});}
});
cricketRouter.post('/matches', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req: AuthenticatedRequest, res) => {
  const body=req.body||{};
  const teamA=String(body.teamA||'').trim(), teamB=String(body.teamB||'').trim();
  const format=String(body.format||'').toUpperCase(), matchCategory=String(body.matchCategory||'INTERNATIONAL').toUpperCase(), tournament=String(body.tournament||'').trim();
  const venue=String(body.venue||'').trim(), matchDate=String(body.matchDate||''), startTime=String(body.startTime||'');
  const oversLimit=Number(body.oversLimit);
  const validDate=/^\d{4}-\d{2}-\d{2}$/.test(matchDate)&&!Number.isNaN(Date.parse(matchDate+'T00:00:00Z'));
  const validTime=/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(startTime);
  const scheduledAt=new Date(matchDate+'T'+startTime+':00+05:30');
  const isUpcoming=Number.isFinite(scheduledAt.getTime())&&scheduledAt.getTime()>Date.now();
  if(!teamA||!teamB||teamA.length>80||teamB.length>80||teamA.toLowerCase()===teamB.toLowerCase()||
    !['T20','ODI','LEAGUE'].includes(format)||!['INTERNATIONAL','DOMESTIC'].includes(matchCategory)||tournament.length>120||venue.length>160||!validDate||!validTime||!isUpcoming||
    !Number.isInteger(oversLimit)||oversLimit<1||oversLimit>50||(format==='T20'&&oversLimit!==20)||(format==='ODI'&&oversLimit!==50)) {
    return res.status(400).json({error:'INVALID_CRICKET_MATCH',message:'Need valid future match details, two different teams and overs limit. Player squads are not required.'});
  }
  try {
    const id = randomUUID();
    const rows = await supabaseRequest<any[]>('POST', 'cricket_matches?select=*', {
      id, tournament, format, match_category:matchCategory, team_a: teamA, team_b: teamB, venue, match_date:matchDate, start_time:startTime, overs_limit:oversLimit,
      team_a_squad:[], team_b_squad:[], team_a_players:[], team_b_players:[],
      status: 'SCHEDULED', current_innings: 1, runs: 0, wickets: 0,
      legal_balls: 0, extras: 0, created_by: req.user!.id, updated_by: req.user!.id,
    }, 'return=representation');
    db.logAudit({ actorId:req.user!.id, actorUsername:req.user!.username, actorRole:req.user!.role,
      action:'CRICKET_MATCH_CREATED', targetType:'CRICKET_MATCH', targetId:id, details:{teamA,teamB,format,matchCategory,tournament,venue,matchDate,startTime,oversLimit} });
    return res.status(201).json({ match: publicMatch(rows[0]) });
  } catch (error: any) {
    return res.status(503).json({ error: error.message || 'CRICKET_MATCH_CREATE_FAILED' });
  }
});
cricketRouter.post('/matches/:matchId/deliveries', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req: AuthenticatedRequest, res) => {
  const body=req.body||{};
  const batterRuns=Number(body.batterRuns);
  const isWicket=Boolean(body.isWicket);
  if(!Number.isInteger(batterRuns)||batterRuns<0||batterRuns>6||Number(body.extras??0)!==0||String(body.extraType||'NONE').toUpperCase()!=='NONE')
    return res.status(400).json({error:'INVALID_CRICKET_SCORE_INPUT'});
  try {
    const matchId=encodeURIComponent(String(req.params.matchId));
    const matches=await supabaseRequest<any[]>('GET','cricket_matches?select=id,status&id=eq.'+matchId+'&limit=1');
    if(!matches?.[0])return res.status(404).json({error:'CRICKET_MATCH_NOT_FOUND'});
    const result=await supabaseRequest<any>('POST','rpc/cricket_record_delivery',{
      p_match_id:String(req.params.matchId),p_actor_id:req.user!.id,p_batter:'',p_bowler:'',
      p_batter_runs:batterRuns,p_extras:0,p_extra_type:'NONE',p_is_wicket:isWicket,
      p_wicket_type:isWicket?'WICKET':'',p_new_batter:'',p_dismissed_batter:''
    });
    if(result?.match){try{await refreshScoreDrivenMarketOdds(result.match,req.user!.id);}catch(oddsError:any){console.error('CRICKET_SCORE_ODDS_REFRESH_FAILED',oddsError?.message||oddsError);}}
    db.logAudit({actorId:req.user!.id,actorUsername:req.user!.username,actorRole:req.user!.role,
      action:'CRICKET_DELIVERY_RECORDED',targetType:'CRICKET_MATCH',targetId:String(req.params.matchId),
      details:{runs:batterRuns,isWicket,deliveryId:result?.delivery_id}});
    return res.json({match:publicMatch(result.match),deliveryId:result.delivery_id});
  } catch(error:any) {
    return res.status(400).json({error:error.message||'CRICKET_DELIVERY_FAILED'});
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
  const status=String(req.body?.status||'').toUpperCase();
  if(!['LIVE','INNINGS_BREAK','COMPLETED','ABANDONED'].includes(status))return res.status(400).json({error:'INVALID_CRICKET_MATCH_STATUS'});
  try{
    const matchId=encodeURIComponent(String(req.params.matchId));
    const rowsNow=await supabaseRequest<any[]>('GET','cricket_matches?select=*&id=eq.'+matchId+'&limit=1');
    const existing=rowsNow?.[0];
    if(!existing)return res.status(404).json({error:'CRICKET_MATCH_NOT_FOUND'});
    const currentInnings=Number(req.body?.currentInnings??existing.current_innings??1);
    if(!Number.isInteger(currentInnings)||currentInnings<1||currentInnings>2)return res.status(400).json({error:'INVALID_CRICKET_INNINGS'});
    const teamA=String(existing.team_a||'').trim(),teamB=String(existing.team_b||'').trim();
    const same=(a:string,b:string)=>a.trim().toLocaleLowerCase()===b.trim().toLocaleLowerCase();
    const firstBat=String(existing.batting_team||'').trim();
    const firstBowl=String(existing.bowling_team||'').trim();
    const enteringSecond=currentInnings===2&&Number(existing.current_innings||1)<2;
    let battingTeam=String(req.body?.battingTeam||existing.batting_team||'').trim();
    let bowlingTeam=String(req.body?.bowlingTeam||existing.bowling_team||'').trim();
    if(enteringSecond){
      battingTeam=firstBowl||teamB;
      bowlingTeam=firstBat||teamA;
    }
    if(status==='LIVE'){
      if(!battingTeam||!bowlingTeam||same(battingTeam,bowlingTeam)||
        ![teamA,teamB].some(t=>same(t,battingTeam))||![teamA,teamB].some(t=>same(t,bowlingTeam)))
        return res.status(400).json({error:'CRICKET_INNINGS_TEAMS_NOT_SET'});
    }
    const resetScore=enteringSecond;
    const patch:any={status,updated_by:req.user!.id,updated_at:new Date().toISOString()};
    if(req.body?.result!==undefined)patch.result=String(req.body.result).slice(0,240);
    if(req.body?.target!==undefined)patch.target=Number(req.body.target);
    if(req.body?.currentInnings!==undefined)patch.current_innings=currentInnings;
    if(resetScore){patch.runs=0;patch.wickets=0;patch.legal_balls=0;patch.extras=0;}
    else {
      if(req.body?.runs!==undefined)patch.runs=Math.max(0,Math.min(1000,Number(req.body.runs)));
      if(req.body?.wickets!==undefined)patch.wickets=Math.max(0,Math.min(10,Number(req.body.wickets)));
      if(req.body?.legalBalls!==undefined)patch.legal_balls=Math.max(0,Math.min(5000,Number(req.body.legalBalls)));
      if(req.body?.extras!==undefined)patch.extras=Math.max(0,Math.min(1000,Number(req.body.extras)));
    }
    if(status==='LIVE'||status==='INNINGS_BREAK'){
      patch.batting_team=battingTeam||null;patch.bowling_team=bowlingTeam||null;
    }
    const saved=await supabaseRequest<any[]>('PATCH',`cricket_matches?id=eq.${matchId}&select=*`,patch,'return=representation');
    if(!saved?.[0])return res.status(404).json({error:'CRICKET_MATCH_NOT_FOUND'});
    if(status==='LIVE'){try{await refreshScoreDrivenMarketOdds(saved[0],req.user!.id);}catch(oddsError:any){console.error('CRICKET_SCORE_ODDS_REFRESH_FAILED',oddsError?.message||oddsError);}}
    db.logAudit({actorId:req.user!.id,actorUsername:req.user!.username,actorRole:req.user!.role,
      action:'CRICKET_MATCH_STATUS_UPDATED',targetType:'CRICKET_MATCH',targetId:String(req.params.matchId),
      details:{status,currentInnings,battingTeam:patch.batting_team,bowlingTeam:patch.bowling_team}});
    return res.json({match:publicMatch(saved[0])});
  }catch(error:any){return res.status(400).json({error:error.message||'CRICKET_MATCH_STATUS_UPDATE_FAILED'});}
});
cricketRouter.post('/matches/:matchId/undo-last-delivery', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req: AuthenticatedRequest, res) => {
  try {
    const result = await supabaseRequest<any>('POST', 'rpc/cricket_undo_last_delivery', {
      p_match_id: String(req.params.matchId), p_actor_id: req.user!.id,
    });
    // Undo changes the authoritative score just like recording a delivery.
    // Reprice from the returned, already-persisted match snapshot so odds never
    // remain tied to the delivery that was just rolled back.
    if(result?.match){
      try{
        await refreshScoreDrivenMarketOdds(result.match,req.user!.id);
      }catch(oddsError:any){
        console.error('CRICKET_SCORE_ODDS_REFRESH_AFTER_UNDO_FAILED',oddsError?.message||oddsError);
      }
    }
    db.logAudit({ actorId:req.user!.id, actorUsername:req.user!.username, actorRole:req.user!.role,
      action:'CRICKET_DELIVERY_UNDONE', targetType:'CRICKET_MATCH', targetId:String(req.params.matchId),
      details:{deliveryId:result?.undone_delivery_id} });
    return res.json({ match:publicMatch(result.match), undoneDeliveryId:result.undone_delivery_id });
  } catch (error:any) {
    return res.status(400).json({ error:error.message || 'CRICKET_UNDO_FAILED' });
  }
});
