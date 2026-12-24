import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { authenticateJWT, requireRole, AuthenticatedRequest } from '../middleware/auth.middleware';
import { db } from '../db/storage';
import { parseSupabaseHttpsConfig } from '../db/supabase-https';
import { UserRole } from '../../../shared/src/types';
import { SYSTEM_WALLETS } from '../../../shared/src/constants';
import { backendWalletService } from '../services/wallet.service';
import { DEFAULT_MARKET_MARGIN_BPS, deriveCricketChaseTarget, normalizeCricketTeamName, parseProviderTeamAWinProbability, priceFancyMarket, priceStandardMarket, scoreDrivenFairOdds, validateCricketScoreSnapshot } from './odds-engine';
import { effectivePlayerCricketStatus, isCompletedByProviderInnings, isProviderScoreLive } from './provider-live-status';
import { requestBlacff07 } from './blacff07-cricket-provider';
import { fanOutCricketLiveScores, mergeProviderScorecardDetails, normalizeBlacff07LiveScore } from './blacff07-live-score-sync';
import { getCricketLiveScoreSnapshot } from './cricket-live-score-cache';
import { hasProviderLiveScoreEvidence, isScheduledFixtureDueForProviderPoll, isScheduledFixtureVisibleDuringStartGrace, scheduledFixtureStartAt } from './scheduled-match-poller';
import { broadcastExchangeEvent } from '../services/realtime-ws.service';
import { hasCricketMarketActivity } from './provider-match-reconciliation';
import { buildPlayerMarketResponse, ensureProviderMarketCreated, persistProviderMatchMarket } from './provider-market-bootstrap';
import { cricketFormatOversLimit, normalizeCricketFeedFormat } from './cricket-format';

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
  return normalizeCricketFeedFormat(formatValue, tournamentValue);
}
function effectivePlayerMatchStatus(row: any, liveScore?: any): string {
  const inningsScores = Array.isArray(liveScore?.inningsScores) && liveScore.inningsScores.length ? liveScore.inningsScores
    : Array.isArray(row.innings_scores) ? row.innings_scores : [];
  if (isCompletedByProviderInnings(inningsScores, liveScore?.currentInnings ?? row.current_innings, row.format, row.result)) return 'COMPLETED';
  return effectivePlayerCricketStatus(row.status, liveScore?.status, Boolean(liveScore));
}

function publicMatch(row: any, liveScore?: any) {
  const predictions = liveScore?.raw_payload?.predictions || {};
  const inningsScores = Array.isArray(liveScore?.inningsScores) && liveScore.inningsScores.length ? liveScore.inningsScores
    : Array.isArray(row.innings_scores) ? row.innings_scores : [];
  const status = effectivePlayerMatchStatus(row, liveScore);
  return {
    id: row.id, tournament: row.tournament, format: row.format, matchCategory: row.match_category || 'INTERNATIONAL',
    teamA: row.team_a, teamB: row.team_b, teamASquad:row.team_a_squad||row.team_a_players||[], teamBSquad:row.team_b_squad||row.team_b_players||[], venue: row.venue, matchDate: row.match_date, startTime: row.start_time,
    oversLimit: row.overs_limit, teamAPlayers: row.team_a_players || [], teamBPlayers: row.team_b_players || [],
    teamACaptain: row.team_a_captain, teamBCaptain: row.team_b_captain,
    teamAWicketkeeper: row.team_a_wicketkeeper, teamBWicketkeeper: row.team_b_wicketkeeper, status,
    currentInnings: liveScore?.currentInnings ?? row.current_innings,
    runs: liveScore?.runs ?? row.runs, wickets: liveScore?.wickets ?? row.wickets,
    legalBalls: liveScore?.legalBalls ?? row.legal_balls, runRate: liveScore?.runRate ?? null,
    extras: row.extras, target: liveScore?.target ?? row.target,
    inningsScores,
    result: row.result, battingTeam: liveScore?.battingTeam ?? row.batting_team, bowlingTeam: liveScore?.bowlingTeam ?? row.bowling_team,
    winProbability: predictions.win_probability ?? liveScore?.winProbability ?? null,
    probabilityTimeline: Array.isArray(predictions.probability_timeline) ? predictions.probability_timeline
      : Array.isArray(liveScore?.probabilityTimeline) ? liveScore.probabilityTimeline : [],
    ballByBall: Array.isArray(predictions.ball_by_ball) ? predictions.ball_by_ball
      : Array.isArray(liveScore?.ballByBall) ? liveScore.ballByBall : [],
    tossWinner: row.toss_winner, tossDecision: row.toss_decision,
    striker: row.striker, nonStriker: row.non_striker, currentBowler: row.current_bowler,
    updatedAt: liveScore?.updatedAt ?? row.updated_at,
  };
}


/**
 * Reprice only markets explicitly initialized by an admin.
 * Match Odds and Bookmaker share the Provider's native fair probability, but retain
 * independent margins and their existing Back/Lay spread. Toss and Fancy remain manual.
 */
/**
 * Fully automatic live pricing. Provider-fed live matches bootstrap Match Odds
 * and Bookmaker without requiring an Admin to enter prices. Main Wallet funds
 * remain individual collateral; they are not synthetic shared order-book liquidity.
 */
async function refreshScoreDrivenMarketOdds(match:any, actorId='system:cricket-odds-engine'):Promise<boolean> {
  if(!match||String(match.status).toUpperCase()!=='LIVE')return false;
  // Provider live-score cache is the authoritative source for ball-by-ball
  // state; cricket_matches stores fixture metadata and may lag between syncs.
  const cached=await getCricketLiveScoreSnapshot();
  const score:any=cached.find((item:any)=>String(item.matchId??item.external_match_id??'')===String(match.id));
  // Automatic markets require a current provider score. Never bootstrap odds
  // from a stale canonical LIVE row or a DB-only fixture with no score snapshot.
  if(!score || String(score.status || '').toUpperCase() !== 'LIVE')return false;
  const scoreTimestamp=Object.prototype.hasOwnProperty.call(score,'updatedAt')?score.updatedAt:score.last_synced_at;
  const scoreSyncedAt=Date.parse(String(scoreTimestamp??''));
  if(!Number.isFinite(scoreSyncedAt)||Date.now()-scoreSyncedAt>3*60*1000||scoreSyncedAt>Date.now()+2*60*1000)return false;
  const pickNumber=(liveValue:any,rowValue:any)=>liveValue!==null&&liveValue!==undefined&&liveValue!==''?Number(liveValue):Number(rowValue);
  const currentInnings=pickNumber(score?.currentInnings,match.current_innings);
  const target=score?.target??deriveCricketChaseTarget(score||{},currentInnings)??match.target??null;
  const teamA=normalizeCricketTeamName(score?.teamA||match.team_a||'');
  const teamB=normalizeCricketTeamName(score?.teamB||match.team_b||'');
  const resolvedFormat=cricketFeedFormat(score?.matchFormat||match.format, match.tournament) || String(match.format||'UNKNOWN');
  const resolvedOversLimit=cricketFormatOversLimit(resolvedFormat, match.tournament);
  const snapshot={
    status:'LIVE',format:resolvedFormat,oversLimit:resolvedOversLimit,
    currentInnings,
    runs:pickNumber(score?.runs,match.runs),wickets:pickNumber(score?.wickets,match.wickets),
    legalBalls:pickNumber(score?.legalBalls,match.legal_balls),
    target:target==null?null:Number(target),
    battingTeam:normalizeCricketTeamName(score?.battingTeam||match.batting_team||''),
    bowlingTeam:normalizeCricketTeamName(score?.bowlingTeam||match.bowling_team||''),
    teamA,teamB,
  };
  if(!Number.isFinite(snapshot.oversLimit)||snapshot.oversLimit<=0||!teamA||!teamB||teamA===teamB)return false;
  try {
    validateCricketScoreSnapshot(snapshot);
  } catch (error) {
    console.warn('[cricket-odds] invalid score snapshot details', {
      matchId: String(match.id), format: snapshot.format, oversLimit: snapshot.oversLimit,
      currentInnings: snapshot.currentInnings, runs: snapshot.runs, wickets: snapshot.wickets,
      legalBalls: snapshot.legalBalls, target: snapshot.target,
      battingTeam: snapshot.battingTeam, bowlingTeam: snapshot.bowlingTeam,
      teamA: snapshot.teamA, teamB: snapshot.teamB,
    });
    throw error;
  }
  const providerProbability=score?.raw_payload?.predictions?.win_probability??score?.winProbability;
  const probabilityA=parseProviderTeamAWinProbability(providerProbability,teamA,teamB);
  // Odds are only priced from the Provider's native win probability. Never
  // invent a probability from score heuristics when the feed omits it.
  if(probabilityA===null)return false;
  const generated=scoreDrivenFairOdds(probabilityA);
  const matchId=encodeURIComponent(String(match.id));
  let [pricingRows,marketRows]=await Promise.all([
    supabaseRequest<any[]>('GET',`cricket_market_pricing?select=market_type,margin_bps,fair_odds&match_id=eq.${matchId}&market_type=in.(MATCH_ODDS,BOOKMAKER)`),
    supabaseRequest<any[]>('GET',`cricket_betting_markets?select=*&match_id=eq.${matchId}&limit=1`)
  ]);
  marketRows=await ensureProviderMarketCreated(
    marketRows,
    ()=>applyTwoWayMarketBootstrap(match,probabilityA,generated),
    ()=>supabaseRequest<any[]>('GET',`cricket_betting_markets?select=*&match_id=eq.${matchId}&limit=1`),
  );
  const existingPricing=new Map((pricingRows||[]).map((row:any)=>[String(row.market_type).toUpperCase(),row]));
  let updated=false;
  for(const marketType of ['MATCH_ODDS','BOOKMAKER']){
    const row:any=existingPricing.get(marketType);
    const previous=row?.fair_odds&&typeof row.fair_odds==='object'?row.fair_odds:{};
    const spreadA=Math.max(0,Number(previous.layA??generated.backA+0.02)-Number(previous.backA??generated.backA));
    const spreadB=Math.max(0,Number(previous.layB??generated.backB+0.02)-Number(previous.backB??generated.backB));
    const fairOdds={backA:generated.backA,layA:Math.min(1000,Math.round((generated.backA+spreadA)*100)/100),
      backB:generated.backB,layB:Math.min(1000,Math.round((generated.backB+spreadB)*100)/100)};
    const marginBps=Number.isInteger(Number(row?.margin_bps))?Number(row.margin_bps):DEFAULT_MARKET_MARGIN_BPS;
    const effective=priceStandardMarket(fairOdds,marginBps);
    await supabaseRequest<any>('POST','rpc/cricket_set_score_driven_market_priced',{
      p_match_id:String(match.id),p_market_type:marketType,
      p_back_odds_a:effective.backA,p_lay_odds_a:effective.layA,
      p_back_odds_b:effective.backB,p_lay_odds_b:effective.layB,
      p_betting_open:true,p_actor_id:actorId,p_margin_bps:marginBps,
      p_fair_odds:fairOdds,p_effective_odds:effective,p_score_snapshot:{...snapshot,probabilityA}
    });
    updated=true;
  }
  try{
    let exchangeRows=await supabaseRequest<any[]>('GET',
      `exchange_markets?select=id&sport=eq.CRICKET&event_id=eq.${matchId}&market_type=eq.MATCH_ODDS&limit=1`);
    let exchangeId=exchangeRows?.[0]?.id;
    if(!exchangeId){
      const created=await supabaseRequest<any[]>('POST','exchange_markets?select=*',{
        id:randomUUID(),sport:'CRICKET',event_id:String(match.id),market_type:'MATCH_ODDS',
        selection_a:'A',selection_b:'B',status:'SUSPENDED',enabled:true,event_status:'LIVE',
        max_order_stake:'10000000',max_market_liability:'50000000',updated_at:new Date().toISOString()
      },'return=representation');
      exchangeId=created?.[0]?.id;
    }
    if(exchangeId){
      const parsed=match.updated_at?new Date(match.updated_at):new Date();
      const updatedAt=Number.isNaN(parsed.getTime())?new Date().toISOString():parsed.toISOString();
      const fairUpdate=await supabaseRequest<any>('POST','rpc/exchange_update_fair_odds',{
        p_market_id:String(exchangeId),p_probability_a:probabilityA,
        p_fair_odds_a:generated.backA,p_fair_odds_b:generated.backB,
        p_score_snapshot:snapshot,p_updated_at:updatedAt
      });
      if(fairUpdate?.staleUpdateIgnored!==true)broadcastExchangeEvent(String(exchangeId),{
        type:'exchange:update',event:'FAIR_ODDS_UPDATED',sequence:fairUpdate?.sequence??null,
        fairOdds:{probabilityA,fairOddsA:generated.backA,fairOddsB:generated.backB},
        scoreSnapshot:snapshot,serverTime:Date.now()
      });
    }
  }catch(error:any){console.error('Automatic exchange fair-odds update failed:',error?.message||String(error));}
  return updated;
}

async function applyTwoWayMarketBootstrap(match:any,probabilityA:number,generated:{backA:number;backB:number}):Promise<void>{
  await persistProviderMatchMarket(String(match.id),probabilityA,generated,
    (path,body)=>supabaseRequest<any>('POST',path,body));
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
    const [fixtures, liveRows, completedRows, existingRows] = await Promise.all([
      supabaseRequest<any[]>('GET', `cricket_fixtures?select=fixture_key,tournament,category,format,team_a,team_b,match_date,start_time,venue,status&source_name=eq.blacff07%2Fcricket-api&match_date=gte.${today}&status=eq.SCHEDULED&order=match_date.asc,start_time.asc&limit=1000`),
      supabaseRequest<any[]>('GET', 'cricket_provider_live_scores?select=external_match_id,tournament,format,team_a,team_b,match_date,venue,status,score_text,overs,batting_team,bowling_team,runs,wickets,legal_balls,current_innings,target,last_synced_at&status=in.(LIVE,IN_PROGRESS,INNINGS_BREAK,UNKNOWN)&order=last_synced_at.desc&limit=200'),
      supabaseRequest<any[]>('GET', 'cricket_provider_live_scores?select=external_match_id,tournament,format,team_a,team_b,match_date,venue,status,score_text,overs,batting_team,bowling_team,runs,wickets,legal_balls,current_innings,target,last_synced_at&status=eq.COMPLETED&order=last_synced_at.desc&limit=500'),
      supabaseRequest<any[]>('GET', 'cricket_matches?select=id&limit=1000'),
    ]);
    const createdIds = new Set((existingRows || []).map((row:any) => String(row.id)));
    // Some provider feeds keep status UNKNOWN even while the score is actively advancing.
    // Only promote those rows when there is score evidence and a fresh provider sync.
    const activeLiveRows = (liveRows || []).filter((row:any) => isProviderScoreLive(row) && cricketFeedFormat(row.format, row.tournament) !== 'TEST');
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
        oversLimit:cricketFormatOversLimit(format, fixture.tournament) || null,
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
        oversLimit:cricketFormatOversLimit(format, live.tournament) || null,
      });
    }
    for (const completed of completedRows || []) {
      const key = `blacff07-${completed.external_match_id}`;
      const format = cricketFeedFormat(completed.format, completed.tournament);
      if (!key || !format || format === 'TEST') continue;
      const id = String(completed.external_match_id);
      output.set(key, {
        fixtureKey:key, tournament:completed.tournament || 'Cricket', format,
        matchCategory:'INTERNATIONAL', teamA:completed.team_a, teamB:completed.team_b,
        venue:completed.venue || 'To be confirmed', matchDate:completed.match_date || '', startTime:null,
        updatedAt:completed.last_synced_at || null, status:'COMPLETED', scoreText:completed.score_text || null,
        overs:completed.overs || null, battingTeam:completed.batting_team || null,
        created:createdIds.has(id), matchId:createdIds.has(id)?id:null,
        oversLimit:cricketFormatOversLimit(format, completed.tournament) || null,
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
      match_date:matchDate, start_time:fixture?.start_time || null, overs_limit:cricketFormatOversLimit(format,tournament),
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
  const existingRows = await supabaseRequest<any[]>('GET',
    'cricket_matches?select=id,source_name,status,team_a,team_b,format,match_date,venue,runs,wickets,legal_balls,current_innings,target,batting_team,bowling_team&source_name=eq.blacff07%2Fcricket-api&limit=1000');
  const existingById = new Map((existingRows || []).map((row:any) => [String(row.id), row]));
  for (const live of activeRows) {
    const id = String(live.external_match_id || '').trim();
    const teamA = String(live.team_a || '').trim();
    const teamB = String(live.team_b || '').trim();
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id) || !teamA || !teamB || teamA.toLowerCase() === teamB.toLowerCase()) continue;
    const format = cricketFeedFormat(live.format, live.tournament);
    if (!format || format === 'TEST') continue;
    const status = String(live.status || '').toUpperCase() === 'INNINGS_BREAK' ? 'INNINGS_BREAK' : 'LIVE';
    const runsFromText = String(live.score_text || '').match(/^(\d+)\s*\/\s*(\d+)/);
    const runs = Number.isInteger(Number(live.runs)) ? Number(live.runs) : runsFromText ? Number(runsFromText[1]) : 0;
    const wickets = Number.isInteger(Number(live.wickets)) ? Number(live.wickets) : runsFromText ? Number(runsFromText[2]) : 0;
    const existing = existingById.get(id);
    const scorePatch: any = {
      status, runs, wickets,
      legal_balls: Number.isInteger(Number(live.legal_balls)) ? Number(live.legal_balls) : 0,
      current_innings: Number(live.current_innings) || 1,
      target: live.target !== null && live.target !== undefined && Number.isInteger(Number(live.target)) ? Number(live.target) : null,
      batting_team: live.batting_team || null, bowling_team: live.bowling_team || null,
      updated_at: live.last_synced_at || new Date().toISOString(),
    };
    if (teamA && teamB && teamA.toLowerCase() !== teamB.toLowerCase()) {
      scorePatch.team_a = teamA;
      scorePatch.team_b = teamB;
    }
    if (format !== 'UNKNOWN') {
      scorePatch.format = format;
      scorePatch.overs_limit = format === 'ODI' ? 50 : format === 'T20' || format === 'LEAGUE' ? 20 : 0;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(live.match_date || ''))) scorePatch.match_date = live.match_date;
    if (live.venue && !/^(?:to be confirmed|tbc|unknown)$/i.test(String(live.venue).trim())) scorePatch.venue = String(live.venue).trim();
    if (existing) {
      // Only provider-owned matches receive provider score updates; admin-created matches remain untouched.
      if (existing.source_name === 'blacff07/cricket-api') {
        const current = existing;
        const metadataChanged = ['team_a','team_b','format','overs_limit'].some(key =>
          scorePatch[key] !== undefined && JSON.stringify(scorePatch[key]) !== JSON.stringify((current as any)[key] ?? null));
        if (metadataChanged) {
          const credentials = getCredentials();
          if (await hasCricketMarketActivity(credentials.url, credentials.apiKey, id)) {
            // Do not invert A/B selections or change match format after a market exists.
            delete scorePatch.team_a;
            delete scorePatch.team_b;
            delete scorePatch.format;
            delete scorePatch.overs_limit;
          }
        }
        const changed = Object.entries(scorePatch)
          .filter(([key, value]) => key !== 'updated_at' && JSON.stringify((current as any)[key] ?? null) !== JSON.stringify(value ?? null));
        if (changed.length) {
          const patch = Object.fromEntries(changed);
          patch.updated_at = scorePatch.updated_at;
          await supabaseRequest<any[]>('PATCH',
            `cricket_matches?id=eq.${encodeURIComponent(id)}&source_name=eq.blacff07%2Fcricket-api`,
            patch, 'return=minimal');
        }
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
      overs_limit: cricketFormatOversLimit(format, live.tournament),
      team_a_squad: [], team_b_squad: [], team_a_players: [], team_b_players: [],
      ...scorePatch, extras: 0, innings_scores: [],
      created_by: 'system:cricket-api', updated_by: 'system:cricket-api',
    }, 'resolution=ignore-duplicates,return=minimal');
  }
}

/**
 * Poll upcoming fixtures directly by Provider match ID near scheduled start.
 * Countdown never changes status: only Provider status or real score progress does.
 */
export async function syncCricketScheduledMatchesNearStart(): Promise<{ due: number; polled: number; live: number; failures: number }> {
  const yesterday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() - 24 * 60 * 60 * 1000));
  const tomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + 24 * 60 * 60 * 1000));
  const fixtures = await supabaseRequest<any[]>('GET',
    `cricket_fixtures?select=fixture_key,tournament,format,team_a,team_b,match_date,start_time,time_zone,venue,status&source_name=eq.blacff07%2Fcricket-api&status=in.(SCHEDULED,LIVE,UNKNOWN)&match_date=gte.${yesterday}&match_date=lte.${tomorrow}&order=match_date.asc,start_time.asc&limit=1000`);
  const dueFixtures = (fixtures || []).filter((fixture: any) => isScheduledFixtureDueForProviderPoll(fixture));
  // Keep the provider request budget bounded while rotating through the entire due set.
  // A fixed first-40 slice starves later fixtures whenever more than 40 are due.
  const batchSize = 40;
  const rotation = dueFixtures.length > batchSize
    ? (Math.floor(Date.now() / (15 * 1000)) * batchSize) % dueFixtures.length
    : 0;
  const due = dueFixtures.length > batchSize
    ? [...dueFixtures.slice(rotation), ...dueFixtures.slice(0, rotation)].slice(0, batchSize)
    : dueFixtures;
  if (!due.length) return { due: 0, polled: 0, live: 0, failures: 0 };
  const previousSnapshots = await getCricketLiveScoreSnapshot().catch(() => []);
  const previousById = new Map<string, any>(previousSnapshots.map((snapshot: any) => [String(snapshot.matchId ?? snapshot.external_match_id ?? ''), snapshot]));
  let polled = 0, live = 0, failures = 0;
  for (let offset = 0; offset < due.length; offset += 5) {
    await Promise.all(due.slice(offset, offset + 5).map(async (fixture: any) => {
      const key = String(fixture.fixture_key || '');
      const id = key.startsWith('blacff07-') ? key.slice('blacff07-'.length) : '';
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) return;
      polled += 1;
      try {
        const providerFixture = {
          id, match_id: id, title: String(fixture.team_a || '') + ' vs ' + String(fixture.team_b || ''),
          teams: [fixture.team_a, fixture.team_b], match_format: fixture.format, format: fixture.format,
          tournament: fixture.tournament, match_date: fixture.match_date, venue: fixture.venue, status: 'SCHEDULED',
        };
        const payload = await requestBlacff07('match/live', id);
        let row = normalizeBlacff07LiveScore(providerFixture, payload);
        if (!row || !hasProviderLiveScoreEvidence(row)) return;
        if (['UNKNOWN', 'SCHEDULED'].includes(String(row.status).toUpperCase())) row.status = 'LIVE';
        row = mergeProviderScorecardDetails(row, previousById.get(id));
        const result = await fanOutCricketLiveScores([row]);
        if (result.failures.length) {
          failures += result.failures.length;
          console.warn('[cricket-provider] scheduled-start score persistence failed', { matchId: id, failures: result.failures });
          return;
        }
        live += 1;
      } catch (error) {
        failures += 1;
        console.warn('[cricket-provider] scheduled-start provider poll failed', { matchId: id, reason: error instanceof Error ? error.message : String(error) });
      }
    }));
  }
  return { due: due.length, polled, live, failures };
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
    if (!format || format === 'TEST') continue;
    const teamA = String(fixture.team_a || '').trim();
    const teamB = String(fixture.team_b || '').trim();
    if (!teamA || !teamB || teamA.toLowerCase() === teamB.toLowerCase()) continue;
    const date = String(fixture.match_date || '');
    const rawTime = String(fixture.start_time || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !rawTime) continue;
    const startsAt = scheduledFixtureStartAt(fixture);
    if (startsAt === null || startsAt < now || startsAt > end) continue;
    const externalId = String(fixture.external_match_id || String(fixture.fixture_key || '').slice('blacff07-'.length));
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(externalId)) continue;
    const row = {
      id: externalId, source_name: 'blacff07/cricket-api', external_match_id: externalId,
      tournament: String(fixture.tournament || 'Cricket').slice(0,120), format,
      match_category: ['DOMESTIC','LEAGUE'].includes(String(fixture.category || '').toUpperCase()) ? 'DOMESTIC' : 'INTERNATIONAL',
      team_a: teamA, team_b: teamB, venue: String(fixture.venue || 'To be confirmed').slice(0,160),
      match_date: date, start_time: rawTime, time_zone: fixture.time_zone || 'Asia/Kolkata',
      overs_limit: cricketFormatOversLimit(format, fixture.tournament),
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

/** Scheduled provider-to-player publication; never run write work inside a player GET. */
export async function syncCricketPlayerWindowFixtures(): Promise<void> {
  await autoPublishPlayerWindowFixtures();
}

export async function syncCricketProviderLiveMatches(): Promise<void> {
  await autoPublishProviderLiveMatches();
  const liveRows=await supabaseRequest<any[]>('GET',
    'cricket_matches?select=id,status,format,overs_limit,current_innings,runs,wickets,legal_balls,target,batting_team,bowling_team,team_a,team_b,updated_at&status=eq.LIVE&source_name=eq.blacff07%2Fcricket-api&limit=200');
  const liveIds=(liveRows||[]).map((match:any)=>String(match.id)).filter(Boolean);
  const terminalMatchIds=new Set<string>();
  if(liveIds.length){
    // Reconcile provider terminal states against canonical LIVE rows. The regular
    // active-score publisher intentionally ignores completed provider rows, so a
    // completed result can otherwise leave the player DB row LIVE indefinitely.
    const providerRows=await supabaseRequest<any[]>('GET',
      `cricket_provider_live_scores?select=external_match_id,status,runs,wickets,legal_balls,current_innings,target,batting_team,bowling_team,innings_scores,last_synced_at&external_match_id=in.(${liveIds.map(encodeURIComponent).join(',')})`);
    const providerById=new Map((providerRows||[]).map((row:any)=>[String(row.external_match_id),row]));
    for(const match of liveRows||[]){
      const provider:any=providerById.get(String(match.id));
      if(!provider)continue;
      const providerStatus=String(provider.status||'').toUpperCase();
      const terminal= ['COMPLETED','COMPLETE','FINISHED','RESULT','NO_RESULT','ABANDONED','CANCELLED','CANCELED'].includes(providerStatus);
      if(!terminal)continue;
      const status=['ABANDONED','CANCELLED','CANCELED'].includes(providerStatus)?'ABANDONED':'COMPLETED';
      await supabaseRequest<any[]>('PATCH',
        `cricket_matches?id=eq.${encodeURIComponent(String(match.id))}&source_name=eq.blacff07%2Fcricket-api&status=eq.LIVE`,
        {status,current_innings:Number.isInteger(Number(provider.current_innings))?Math.max(1,Math.min(4,Number(provider.current_innings))):match.current_innings,
          runs:Number.isInteger(Number(provider.runs))?Number(provider.runs):match.runs,
          wickets:Number.isInteger(Number(provider.wickets))?Number(provider.wickets):match.wickets,
          legal_balls:Number.isInteger(Number(provider.legal_balls))?Number(provider.legal_balls):match.legal_balls,
          target:provider.target??match.target,batting_team:provider.batting_team??match.batting_team,
          bowling_team:provider.bowling_team??match.bowling_team,
          innings_scores:Array.isArray(provider.innings_scores)?provider.innings_scores:[],
          result:provider.result??null,updated_at:provider.last_synced_at||new Date().toISOString()});
      terminalMatchIds.add(String(match.id));
    }
  }
  for(const match of liveRows||[]){
    if(terminalMatchIds.has(String(match.id)))continue;
    try{await refreshScoreDrivenMarketOdds(match);}
    catch(error:any){console.warn('[cricket-odds] automatic repricing skipped',{matchId:match.id,reason:error?.message||String(error)});}
  }
}

cricketRouter.get('/matches', async (_req, res) => {
  try {
    // Supabase cricket_matches is the only player match-list source.
    // Provider-specific fixture/score tables are ingestion and diagnostics only.
    const today = indiaDateKey();
    const rows = await supabaseRequest<any[]>('GET',
      'cricket_matches?select=*&order=match_date.asc,start_time.asc&limit=2000');
    const now = Date.now();
    const cachedScores = await getCricketLiveScoreSnapshot();
    const scoreByMatchId = new Map((cachedScores || []).map(score => [String(score.matchId), score]));
    const terminalStatuses = ['COMPLETED','FINISHED','RESULT','ABANDONED','CANCELLED','NO_RESULT'];
    const playerMatches = (Array.isArray(rows) ? rows : []).filter((row:any) => {
      const score = scoreByMatchId.get(String(row.id));
      const status = effectivePlayerMatchStatus(row, score);
      if (String(row.format || '').toUpperCase() === 'TEST') return false;
      if (terminalStatuses.includes(status) || ['LIVE','INNINGS_BREAK'].includes(status)) return true;
      if (status !== 'SCHEDULED' || !row.match_date) return false;
      // Show every future fixture, not only the next 24 hours. Keep a short
      // grace window for a scheduled match while the provider changes it to LIVE.
      if (String(row.match_date) < today) return false;
      const startsAt = scheduledFixtureStartAt(row);
      return startsAt === null || startsAt >= now - 6 * 60 * 60 * 1000;
    }).map((row:any) => publicMatch(row, scoreByMatchId.get(String(row.id))));
    playerMatches.sort((a:any,b:any) => {
      const terminal = (status:any) => terminalStatuses.includes(String(status || '').toUpperCase()) ? 1 : 0;
      if (terminal(a.status) !== terminal(b.status)) return terminal(a.status) - terminal(b.status);
      const left = new Date(`${a.matchDate || '9999-12-31'}T${a.startTime || '23:59:59'}+05:30`).getTime();
      const right = new Date(`${b.matchDate || '9999-12-31'}T${b.startTime || '23:59:59'}+05:30`).getTime();
      return left - right;
    });
    return res.json({ matches: playerMatches, playerWindowHours: 24, source: 'supabase.cricket_matches' });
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
    return res.json(buildPlayerMarketResponse(publicMatch(matches[0]),markets,pricing));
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
// Manual Cricket Admin match creation and score-entry endpoints are retired.
// Matches are imported exclusively from the configured cricket provider.
cricketRouter.post('/matches', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), (_req, res) =>
  res.status(410).json({error:'MANUAL_CRICKET_MATCHES_DISABLED',message:'Cricket matches are provider-fed only.'}));
cricketRouter.post('/matches/:matchId/deliveries', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), (_req, res) =>
  res.status(410).json({error:'MANUAL_CRICKET_SCORING_DISABLED',message:'Live scores are supplied by the cricket provider.'}));
cricketRouter.patch('/matches/:matchId/toss', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), (_req, res) =>
  res.status(410).json({error:'MANUAL_CRICKET_TOSS_DISABLED',message:'Match details and score are provider-controlled.'}));
cricketRouter.patch('/matches/:matchId/status', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), (_req, res) =>
  res.status(410).json({error:'MANUAL_CRICKET_STATUS_DISABLED',message:'Match status is provider-controlled.'}));
cricketRouter.post('/matches/:matchId/undo-last-delivery', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), (_req, res) =>
  res.status(410).json({error:'MANUAL_CRICKET_SCORING_DISABLED',message:'Manual score corrections are disabled.'}));
