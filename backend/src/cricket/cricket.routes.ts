import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { authenticateJWT, requireRole, AuthenticatedRequest } from '../middleware/auth.middleware';
import { db } from '../db/storage';
import { parseSupabaseHttpsConfig } from '../db/supabase-https';
import { UserRole } from '../../../shared/src/types';
import { SYSTEM_WALLETS } from '../../../shared/src/constants';
import { backendWalletService } from '../services/wallet.service';
import { DEFAULT_MARKET_MARGIN_BPS, calculateLiquidityFairProbability, calculateScoreDrivenWinProbability, deriveCricketChaseTarget, normalizeCricketTeamName, normalizeWinProbabilityForOdds, selectCricketOddsProbability, parseProviderTeamAWinProbability, priceFancyMarket, priceStandardMarket, scoreDrivenFairOdds, validateCricketScoreSnapshot } from './odds-engine';
import { effectivePlayerCricketStatus, isCompletedByProviderInnings, resolveCricketExchangeMarketConfig } from './provider-live-status';
import { requestBlacff07 } from './blacff07-cricket-provider';
import { fanOutCricketLiveScores, mergeProviderScorecardDetails, normalizeBlacff07LiveScore } from './blacff07-live-score-sync';
import { getCricketLiveScoreSnapshot } from './cricket-live-score-cache';
import { hasProviderLiveScoreEvidence, isScheduledFixtureDueForProviderPoll, isScheduledFixtureVisibleDuringStartGrace, scheduledFixtureStartAt } from './scheduled-match-poller';
import { broadcastExchangeEvent } from '../services/realtime-ws.service';
import { hasCricketMarketActivity } from './provider-match-reconciliation';
import { getProviderMarketOdds, listProviderMarketOdds, setProviderMarketOdds } from './provider-market-odds-cache';
import { cricketFormatOversLimit, normalizeCricketFeedFormat } from './cricket-format';
import { executeProviderWinnerMarketSettlements, resolveProviderMatchSettlement } from './provider-match-settlement';
import { resolveSettlementActorId } from './settlement-actor';
import { OpenBetMatchCursor } from './open-bet-match-cursor';
import { ScoreDrivenOddsRefreshGate } from './score-driven-odds-refresh-gate';
import { getProviderOrderBookQuotes } from './provider-order-book-cache';
import { retryCachedProviderFinalResult } from './provider-final-result-cache';
import { buildProviderLiveMatchLookupPath, buildProviderLiveMatchMetadataRows } from './provider-live-match-publication';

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

const providerSettlementCompleted = new Set<string>();
const providerSettlementLastAttempt = new Map<string, number>();

async function resolveCricketAutoSettlementActor(candidate: unknown): Promise<string> {
  return resolveSettlementActorId(candidate, {
    findActiveUserById: async (id) => {
      const users = await supabaseRequest<any[]>('GET',
        `users?select=id&id=eq.${encodeURIComponent(id)}&is_active=eq.true&limit=1`);
      return users?.[0]?.id ? String(users[0].id) : null;
    },
    findActiveOwner: async () => {
      const owners = await supabaseRequest<any[]>('GET',
        'users?select=id&role=eq.OWNER&is_active=eq.true&order=created_at.asc&limit=1');
      return owners?.[0]?.id ? String(owners[0].id) : null;
    },
  });
}

/**
 * Settle winner-based markets only after the provider returns an explicit final
 * result. Fancy markets are score-line markets and must not be settled from the
 * match winner; the current scraper does not expose historical over checkpoints.
 */
function providerFinalScoreSnapshot(row: any): {
  teamA: string; teamB: string; innings: Array<Record<string, unknown>>;
  summary: string; capturedAt: string; source: string;
} {
  const normalized = Array.isArray(row?.innings_scores) ? row.innings_scores
    : Array.isArray(row?.inningsScores) ? row.inningsScores : [];
  const scoreEnvelope = row?.raw_payload?.score ?? {};
  const scoreData = scoreEnvelope?.data?.match ?? scoreEnvelope?.data ?? scoreEnvelope;
  const rawInnings = Array.isArray(scoreData?.innings) ? scoreData.innings
    : Array.isArray(scoreData?.innings_scores) ? scoreData.innings_scores : [];
  const source = normalized.length ? normalized : rawInnings;
  const innings = source.map((item: any, index: number) => ({
    innings: Number(item?.innings_number ?? item?.inningsNumber ?? item?.innings ?? index + 1),
    battingTeam: String(item?.batting_team ?? item?.battingTeam ?? item?.team ?? ''),
    runs: Number.isInteger(Number(item?.runs ?? item?.total_runs)) ? Number(item?.runs ?? item?.total_runs) : null,
    wickets: Number.isInteger(Number(item?.wickets)) ? Number(item.wickets) : null,
    overs: item?.overs == null ? null : String(item.overs),
    extras: Number.isInteger(Number(item?.extras)) ? Number(item.extras) : null,
  })).filter((item: any) => item.runs !== null && item.wickets !== null);
  if (!innings.length && Number.isInteger(Number(row?.runs)) && Number.isInteger(Number(row?.wickets))) {
    innings.push({
      innings: Number(row?.current_innings ?? row?.currentInnings ?? 1),
      battingTeam: String(row?.batting_team ?? row?.battingTeam ?? ''),
      runs: Number(row.runs), wickets: Number(row.wickets),
      overs: row?.overs == null ? null : String(row.overs),
      extras: null,
    });
  }
  return {
    teamA: String(row?.team_a ?? row?.teamA ?? ''),
    teamB: String(row?.team_b ?? row?.teamB ?? ''),
    innings,
    summary: String(row?.score_text ?? row?.scoreText ?? scoreData?.current_score ?? ''),
    capturedAt: String(row?.last_synced_at ?? row?.updatedAt ?? new Date().toISOString()),
    source: 'blacff07/cricket-api',
  };
}

async function autoSettleProviderMatch(row: any): Promise<boolean> {
  const resolution = resolveProviderMatchSettlement(row);
  if (!resolution) return false;
  const matchId = String(row?.external_match_id || '');
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(matchId) || providerSettlementCompleted.has(matchId)) return false;
  const now = Date.now();
  if (now - (providerSettlementLastAttempt.get(matchId) || 0) < 60_000) return false;
  providerSettlementLastAttempt.set(matchId, now);
  const finalScore = providerFinalScoreSnapshot(row);
  if (resolution.kind === 'WINNER' && finalScore.innings.length < 2) {
    console.info('[cricket-auto-settlement] explicit winner waiting for both final innings scores', {
      matchId, availableInnings: finalScore.innings.length,
    });
    return false;
  }

  const encodedId = encodeURIComponent(matchId);
  const matches = await supabaseRequest<any[]>('GET',
    `cricket_matches?select=id,status,team_a,team_b,toss_winner,created_by,final_score,result_confirmed_at&id=eq.${encodedId}&limit=1`);
  const match = matches?.[0];
  if (!match) {
    console.info('[cricket-auto-settlement] canonical match not created; skipped', { matchId });
    return false;
  }

  let outcome: 'A' | 'B' | 'VOID' = 'VOID';
  if (resolution.kind === 'WINNER') {
    const winnerKey = resolution.winner.toLowerCase().replace(/[^a-z0-9]/g, '');
    const teamAKey = String(match.team_a || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const teamBKey = String(match.team_b || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (winnerKey === teamAKey) outcome = 'A';
    else if (winnerKey === teamBKey) outcome = 'B';
    else {
      console.warn('[cricket-auto-settlement] provider winner does not match canonical teams', {
        matchId, providerWinner: resolution.winner,
      });
      return false;
    }
  }

  const canonicalStatus = resolution.kind === 'VOID'
    && ['ABANDONED', 'NO_RESULT'].includes(resolution.reason) ? 'ABANDONED' : 'COMPLETED';
  if (!match.result_confirmed_at) {
    await supabaseRequest<any>('PATCH', `cricket_matches?id=eq.${encodedId}&result_confirmed_at=is.null`, {
      status: canonicalStatus,
      winner_team: resolution.kind === 'WINNER' ? resolution.winner : null,
      provider_result: String(resolution.providerResult || '').slice(0, 500),
      final_score: finalScore,
      result_confirmed_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }, 'return=minimal');
  }

  const openBets = await supabaseRequest<any[]>('GET',
    `cricket_virtual_bets?select=id,market_type&match_id=eq.${encodedId}&status=eq.OPEN&limit=1000`);
  const marketTypes = [...new Set((openBets || []).map((bet: any) => String(bet.market_type || '').toUpperCase()))];
  const tossWinnerKey = String(match.toss_winner || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const teamAKey = String(match.team_a || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const teamBKey = String(match.team_b || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const canSettleToss = resolution.kind === 'VOID'
    || (Boolean(tossWinnerKey) && (tossWinnerKey === teamAKey || tossWinnerKey === teamBKey));
  const hasSettleableVirtualWinnerBets = marketTypes.some((marketType) =>
    ['MATCH_ODDS', 'BOOKMAKER'].includes(marketType)
      || (marketType === 'TOSS' && canSettleToss));
  const virtualSettlementActorId = hasSettleableVirtualWinnerBets
    ? await resolveCricketAutoSettlementActor(match.created_by)
    : null;

  const virtualSettlement = await executeProviderWinnerMarketSettlements({
    resolution, teamA: String(match.team_a || ''), teamB: String(match.team_b || ''),
    marketTypes, tossWinner: match.toss_winner,
    settle: async (marketType, marketOutcome) => {
      await supabaseRequest<any>('POST', 'rpc/cricket_settle_virtual_token_bets', {
        p_match_id: matchId, p_market_type: marketType, p_outcome: marketOutcome,
        p_actor_id: virtualSettlementActorId!,
      });
    },
  });
  const fancyPending = virtualSettlement.fancyPending;
  let settlementExecuted = virtualSettlement.executed;

  const exchangeMarkets = await supabaseRequest<any[]>('GET',
    `exchange_markets?select=id,created_by&sport=eq.CRICKET&event_id=eq.${encodedId}&market_type=eq.MATCH_ODDS&limit=1`);
  const exchangeMarket = exchangeMarkets?.[0];
  const exchangeMarketId = exchangeMarket?.id;
  if (exchangeMarketId) {
    // Validate the market creator against active users. Provider/system IDs
    // (including non-null values such as system:cricket-api) must never reach
    // settlement RPCs whose actor columns reference users.id.
    const settlementActorId = await resolveCricketAutoSettlementActor(exchangeMarket.created_by);
    const exchangeSettlement = await supabaseRequest<any>('POST', 'rpc/exchange_settle_market', {
      p_market_id: String(exchangeMarketId),
      p_outcome: outcome,
      p_actor_id: settlementActorId,
      p_idempotency_key: `CRICKET_EXCHANGE_SETTLE_${matchId}_${outcome}`,
    });
    settlementExecuted = true;
    broadcastExchangeEvent(String(exchangeMarketId), {
      type: 'exchange:update', event: 'MARKET_SETTLED', sequence: null, outcome,
      settlement: exchangeSettlement, serverTime: Date.now(),
    });
  }

  if (!settlementExecuted) {
    console.info('[cricket-auto-settlement] explicit result found but no settleable winner market was executed', {
      matchId, marketTypes, fancyPending,
    });
    return false;
  }
  providerSettlementCompleted.add(matchId);
  if (fancyPending) {
    console.warn('[cricket-auto-settlement] winner markets settled; Fancy bets require their own over score-line result', { matchId });
  }
  console.info('[cricket-auto-settlement] provider result processed', {
    matchId, outcome, winner: resolution.kind === 'WINNER' ? resolution.winner : null,
    reason: resolution.kind === 'VOID' ? resolution.reason : null,
    marketTypes, fancyPending,
  });
  return true;
}

function indiaDateKey(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

function cricketFeedFormat(formatValue: unknown, tournamentValue: unknown): string|null {
  return normalizeCricketFeedFormat(formatValue, tournamentValue);
}
function effectivePlayerMatchStatus(row: any, liveScore?: any): string {
  const inningsScores = Array.isArray(liveScore?.inningsScores) ? liveScore.inningsScores : [];
  if (isCompletedByProviderInnings(inningsScores, liveScore?.currentInnings, row.format, null)) return 'COMPLETED';
  return effectivePlayerCricketStatus(row.status, liveScore?.status, Boolean(liveScore));
}

function publicMatch(row: any, liveScore?: any) {
  const predictions = liveScore?.raw_payload?.predictions || {};
  const inningsScores = Array.isArray(liveScore?.inningsScores) ? liveScore.inningsScores : [];
  const status = effectivePlayerMatchStatus(row, liveScore);
  return {
    id: row.id, tournament: row.tournament, format: row.format, matchCategory: row.match_category || 'INTERNATIONAL',
    teamA: row.team_a, teamB: row.team_b, teamASquad:row.team_a_squad||row.team_a_players||[], teamBSquad:row.team_b_squad||row.team_b_players||[], venue: row.venue, matchDate: row.match_date, startTime: row.start_time,
    oversLimit: row.overs_limit, teamAPlayers: row.team_a_players || [], teamBPlayers: row.team_b_players || [],
    teamACaptain: row.team_a_captain, teamBCaptain: row.team_b_captain,
    teamAWicketkeeper: row.team_a_wicketkeeper, teamBWicketkeeper: row.team_b_wicketkeeper, status,
    currentInnings: liveScore?.currentInnings ?? null,
    runs: liveScore?.runs ?? null, wickets: liveScore?.wickets ?? null,
    legalBalls: liveScore?.legalBalls ?? null, runRate: liveScore?.runRate ?? null,
    extras: null, target: liveScore?.target ?? null,
    inningsScores,
    result: null, battingTeam: liveScore?.battingTeam ?? null, bowlingTeam: liveScore?.bowlingTeam ?? null,
    winProbability: predictions.win_probability ?? liveScore?.winProbability ?? null,
    probabilityTimeline: Array.isArray(predictions.probability_timeline) ? predictions.probability_timeline
      : Array.isArray(liveScore?.probabilityTimeline) ? liveScore.probabilityTimeline : [],
    ballByBall: Array.isArray(predictions.ball_by_ball) ? predictions.ball_by_ball
      : Array.isArray(liveScore?.ballByBall) ? liveScore.ballByBall : [],
    tossWinner: row.toss_winner, tossDecision: row.toss_decision,
    striker: null, nonStriker: null, currentBowler: null,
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
type ProviderOddsMetadata = {
  expiresAt: number;
  exchangeId: string | null;
  exchangeEnabled: boolean;
  exchangeStatus: string;
};
const providerOddsMetadataCache = new Map<string, ProviderOddsMetadata>();
const PROVIDER_ODDS_METADATA_TTL_MS = 60_000;
const MAX_PROVIDER_ODDS_METADATA_CACHE_ENTRIES = 500;

function pruneProviderOddsMetadataCache(now: number): void {
  for (const [key, value] of providerOddsMetadataCache) {
    if (value.expiresAt <= now) providerOddsMetadataCache.delete(key);
  }
  while (providerOddsMetadataCache.size >= MAX_PROVIDER_ODDS_METADATA_CACHE_ENTRIES) {
    const oldestKey = providerOddsMetadataCache.keys().next().value;
    if (oldestKey === undefined) break;
    providerOddsMetadataCache.delete(oldestKey);
  }
}

async function getProviderOddsMetadata(matchId: string): Promise<ProviderOddsMetadata> {
  const key = String(matchId);
  const now = Date.now();
  const cached = providerOddsMetadataCache.get(key);
  if (cached && cached.expiresAt > now) {
    // Refresh insertion order so frequently active matches remain resident.
    providerOddsMetadataCache.delete(key);
    providerOddsMetadataCache.set(key, cached);
    return cached;
  }

  const encodedId = encodeURIComponent(key);
  const exchangeRows = await supabaseRequest<any[]>('GET',
    `exchange_markets?select=id,enabled,status&sport=eq.CRICKET&event_id=eq.${encodedId}&market_type=eq.MATCH_ODDS&limit=1`);
  const exchangeId = exchangeRows?.[0]?.id ? String(exchangeRows[0].id) : null;
  const metadata: ProviderOddsMetadata = {
    expiresAt: now + PROVIDER_ODDS_METADATA_TTL_MS,
    exchangeId,
    exchangeEnabled: exchangeRows?.[0]?.enabled === true,
    exchangeStatus: String(exchangeRows?.[0]?.status || 'SUSPENDED').toUpperCase(),
  };
  pruneProviderOddsMetadataCache(now);
  providerOddsMetadataCache.set(key, metadata);
  return metadata;
}

// Keep the exchange's 20-second stale-score guard fresh while avoiding per-ball repricing churn.
const scoreDrivenOddsRefreshGate = new ScoreDrivenOddsRefreshGate(10_000);

async function refreshScoreDrivenMarketOdds(match:any):Promise<boolean> {
  if(!match)return false;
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
  if(!teamA||!teamB||teamA===teamB)return false;
  // Score feeds can publish the same scoreboard every 3 seconds. Skip repeated
  // odds calculations for identical score states, but refresh the exchange's
  // score-freshness timestamp on a short heartbeat.
  const providerProbabilityForFingerprint=score?.raw_payload?.predictions?.win_probability??score?.winProbability??null;
  const refreshFingerprint=JSON.stringify({...snapshot,providerProbability:providerProbabilityForFingerprint});
  if(!scoreDrivenOddsRefreshGate.shouldRefresh(String(match.id),refreshFingerprint,Date.now()))return false;
  let scoreSnapshotValid=true;
  try {
    validateCricketScoreSnapshot(snapshot);
  } catch (error:any) {
    scoreSnapshotValid=false;
    console.warn('[cricket-odds] score snapshot unavailable for model fallback', {
      matchId:String(match.id),reason:error?.message||String(error),format:snapshot.format,
      oversLimit:snapshot.oversLimit,currentInnings:snapshot.currentInnings,runs:snapshot.runs,
      wickets:snapshot.wickets,legalBalls:snapshot.legalBalls,target:snapshot.target,
      battingTeam:snapshot.battingTeam,bowlingTeam:snapshot.bowlingTeam,
    });
  }
  const oddsMetadata = await getProviderOddsMetadata(String(match.id));
  if (['SETTLED','CLOSED'].includes(oddsMetadata.exchangeStatus)) return false;
  // Order-book state is live betting data: never retain quotes in the metadata cache.
  const liquidityQuotes = oddsMetadata.exchangeId
    ? await getProviderOrderBookQuotes(oddsMetadata.exchangeId, () =>
      supabaseRequest<any[]>('GET',
        `exchange_orders?select=selection,odds,remaining_stake&market_id=eq.${encodeURIComponent(oddsMetadata.exchangeId!)}&status=in.(OPEN,PARTIAL)&remaining_stake=gt.0&limit=1000`))
    : [];
  const liquidityProbability = calculateLiquidityFairProbability(liquidityQuotes || [], 'A', 'B');
  const providerProbability=score?.raw_payload?.predictions?.win_probability??score?.winProbability;
  const providerWinProbability=parseProviderTeamAWinProbability(providerProbability,teamA,teamB);
  const scoreWinProbability=scoreSnapshotValid?calculateScoreDrivenWinProbability(snapshot):null;
  const existingOdds=listProviderMarketOdds(String(match.id));
  const selectedPricing=selectCricketOddsProbability({
    liquidityProbability,providerProbability:providerWinProbability,scoreProbability:scoreWinProbability,
    hasExistingOdds:existingOdds.length>0,
  });
  const pricingSource=selectedPricing.source;
  const rawProbabilityA=selectedPricing.probabilityA;
  if(rawProbabilityA===null||pricingSource===null){
    console.info('[cricket-odds] no valid probability available; keeping existing generated prices',{
      matchId:String(match.id),scoreSnapshotValid,hasExistingOdds:existingOdds.length>0,
    });
    return false;
  }
  // Provider probabilities can be arbitrarily close to 0/1. The exchange
  // rejects prices below 1.01, so normalize to the executable range before
  // generating either market rather than dropping the entire repricing cycle.
  const updatedAt=new Date(scoreSyncedAt).toISOString();
  let updated=false;
  for(const marketType of ['MATCH_ODDS','BOOKMAKER'] as const){
    const previous=getProviderMarketOdds(String(match.id),marketType);
    const previousFair=previous?.fairOdds;
    const marginBps=previous?.marginBps??DEFAULT_MARKET_MARGIN_BPS;
    const probabilityA=normalizeWinProbabilityForOdds(rawProbabilityA,marginBps);
    const generated=scoreDrivenFairOdds(probabilityA);
    const spreadA=Math.max(0,Number(previousFair?.layA??generated.backA+0.02)-Number(previousFair?.backA??generated.backA));
    const spreadB=Math.max(0,Number(previousFair?.layB??generated.backB+0.02)-Number(previousFair?.backB??generated.backB));
    const fairOdds={backA:generated.backA,layA:Math.min(1000,Math.round((generated.backA+spreadA)*100)/100),
      backB:generated.backB,layB:Math.min(1000,Math.round((generated.backB+spreadB)*100)/100)};
    const effective=priceStandardMarket(fairOdds,marginBps);
    setProviderMarketOdds({
      matchId:String(match.id),marketType,probabilityA,fairOdds,effectiveOdds:effective,
      marginBps,source:pricingSource,updatedAt,
    });
    updated=true;
  }
  try{
    let exchangeId=oddsMetadata.exchangeId;
    let createdExchangeMarket=false;
    if(!exchangeId){
      const created=await supabaseRequest<any[]>('POST','exchange_markets?select=*',{
        id:randomUUID(),sport:'CRICKET',event_id:String(match.id),market_type:'MATCH_ODDS',
        selection_a:'A',selection_b:'B',status:'SUSPENDED',enabled:true,event_status:'LIVE',
        max_order_stake:'10000000',max_market_liability:'50000000',updated_at:new Date().toISOString()
      },'return=representation');
      exchangeId=created?.[0]?.id ? String(created[0].id) : null;
      createdExchangeMarket=Boolean(exchangeId);
      oddsMetadata.exchangeId=exchangeId;
      oddsMetadata.exchangeEnabled=Boolean(exchangeId);
      oddsMetadata.exchangeStatus='SUSPENDED';
    }
    if(exchangeId){
      // Persist only the market identity and score-freshness timestamp required
      // by the atomic order RPC. Probability, odds and score snapshots stay in backend memory.
      // Never auto-resume an existing suspended market: it may have been
      // suspended by the stale-score guard or deliberately by an Owner.
      // A newly-created market is activated once; subsequent status changes
      // remain under the explicit Owner market-status control.
      await supabaseRequest<any[]>('PATCH',
        `exchange_markets?id=eq.${encodeURIComponent(String(exchangeId))}`,
        {event_status:'LIVE',...(createdExchangeMarket?{status:'IN_PLAY'}:{}),
          last_score_at:updatedAt,updated_at:new Date().toISOString()},
        'return=minimal');
      if(createdExchangeMarket) oddsMetadata.exchangeStatus='IN_PLAY';
      const matchOdds=getProviderMarketOdds(String(match.id),'MATCH_ODDS');
      broadcastExchangeEvent(String(exchangeId),{
        type:'exchange:update',event:'FAIR_ODDS_UPDATED',sequence:null,
        fairOdds:matchOdds?{probabilityA:matchOdds.probabilityA,
          fairOddsA:matchOdds.effectiveOdds.backA,fairOddsB:matchOdds.effectiveOdds.backB,
          source:matchOdds.source}:null,
        serverTime:Date.now()
      });
    }
  }catch(error:any){
    console.error('[cricket-odds] backend pricing generated but exchange market metadata update failed; retrying next provider tick:',error?.message||String(error));
    throw error;
  }
  console.info('[cricket-odds] backend odds cache refreshed', {
    matchId:String(match.id),probabilityA:rawProbabilityA,source:pricingSource,marketTypes:['MATCH_ODDS','BOOKMAKER'],
    updatedAt
  });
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
  const rows = await getCricketLiveScoreSnapshot();
  return res.json({ matches: (rows || []).map((row:any) => ({
    id: row.matchId, sourceName: 'blacff07/cricket-api', tournament: row.tournament || null,
    format: row.matchFormat || null, teamA: row.teamA, teamB: row.teamB,
    matchDate: row.matchDate || null, venue: row.venue || null, sourceUrl: row.sourceUrl || null, status: row.status,
    scoreText: row.scoreText, runs: row.runs, wickets: row.wickets, overs: row.overs,
    legalBalls: row.legalBalls, runRate: row.runRate, target: row.target,
    currentInnings: row.currentInnings, battingTeam: row.battingTeam, bowlingTeam: row.bowlingTeam,
    scorecardAvailable: row.scorecardAvailable, scorecardMessage: row.scorecardMessage, updatedAt: row.updatedAt,
  })) });
});


// Cricket Admin-only feed: provider fixtures/scores are not exposed in the player match list.
cricketRouter.get('/admin-feed', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (_req, res) => {
  try {
    // Admin and Player must consume the exact same canonical match catalog and
    // visibility rules. Provider fixture tables are ingestion-only, not a second
    // independently filtered match list.
    const today = indiaDateKey();
    const [rows, cachedScores] = await Promise.all([
      supabaseRequest<any[]>('GET',
        'cricket_matches?select=*&order=match_date.asc,start_time.asc&limit=2000'),
      getCricketLiveScoreSnapshot(),
    ]);
    const now = Date.now();
    const scoreByMatchId = new Map((cachedScores || []).map((score:any) => [String(score.matchId), score]));
    const terminalStatuses = ['COMPLETED','FINISHED','RESULT','ABANDONED','CANCELLED','NO_RESULT'];
    const visibleRows = (Array.isArray(rows) ? rows : []).filter((row:any) => {
      const score = scoreByMatchId.get(String(row.id));
      const status = effectivePlayerMatchStatus(row, score);
      if (terminalStatuses.includes(status) || ['LIVE','INNINGS_BREAK'].includes(status)) return true;
      if (status !== 'SCHEDULED' || !row.match_date || String(row.match_date) < today) return false;
      const startsAt = scheduledFixtureStartAt(row);
      return startsAt === null || startsAt >= now - 6 * 60 * 60 * 1000;
    });
    visibleRows.sort((a:any,b:any) => {
      const terminal = (row:any) => terminalStatuses.includes(effectivePlayerMatchStatus(
        row, scoreByMatchId.get(String(row.id))));
      if (terminal(a) !== terminal(b)) return terminal(a) ? 1 : -1;
      const left = new Date(`${a.match_date || '9999-12-31'}T${a.start_time || '23:59:59'}+05:30`).getTime();
      const right = new Date(`${b.match_date || '9999-12-31'}T${b.start_time || '23:59:59'}+05:30`).getTime();
      return left - right;
    });
    const matches = visibleRows.map((row:any) => {
      const id = String(row.id);
      const score:any = scoreByMatchId.get(id);
      const match = publicMatch(row, score);
      return {
        fixtureKey: String(row.source_name || '') === 'blacff07/cricket-api' ? `blacff07-${id}` : `canonical-${id}`,
        tournament: row.tournament || 'Cricket',
        format: row.format || 'UNKNOWN',
        matchCategory: row.match_category || 'INTERNATIONAL',
        teamA: row.team_a, teamB: row.team_b, venue: row.venue,
        matchDate: row.match_date || '', startTime: row.start_time || null,
        status: match.status || 'UNKNOWN',
        scoreText: score?.scoreText || score?.score_text || null,
        overs: score?.overs || null, battingTeam: match.battingTeam || null,
        updatedAt: score?.updatedAt || match.updatedAt || null,
        created: true, matchId: id,
        oversLimit: Number(row.overs_limit) || null,
      };
    });
    return res.json({ matches, source: 'supabase.cricket_matches' });
  } catch (error:any) { return res.status(503).json({ error:error.message || 'CRICKET_ADMIN_FEED_UNAVAILABLE' }); }
});

cricketRouter.post('/matches/from-feed', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req:AuthenticatedRequest, res) => {
  const fixtureKey = String(req.body?.fixtureKey || '').trim();
  if (!/^blacff07-[A-Za-z0-9_-]{1,80}$/.test(fixtureKey)) return res.status(400).json({error:'INVALID_CRICKET_FEED_FIXTURE'});
  const id = fixtureKey.slice('blacff07-'.length);
  try {
    const existing = await supabaseRequest<any[]>('GET', `cricket_matches?select=*&id=eq.${encodeURIComponent(id)}&limit=1`);
    if (existing?.[0]) return res.json({match:publicMatch(existing[0]), alreadyCreated:true});
    const [fixtureRows, cachedScores] = await Promise.all([
      supabaseRequest<any[]>('GET', `cricket_fixtures?select=*&fixture_key=eq.${encodeURIComponent(fixtureKey)}&limit=1`),
      getCricketLiveScoreSnapshot(),
    ]);
    const fixture = fixtureRows?.[0] || null;
    const live:any = (cachedScores || []).find((row:any) => String(row.matchId) === id) || null;
    if (!fixture && !live) return res.status(404).json({error:'CRICKET_FEED_MATCH_NOT_FOUND'});
    const teamA = String(fixture?.team_a || live?.teamA || '').trim();
    const teamB = String(fixture?.team_b || live?.teamB || '').trim();
    if (!teamA || !teamB || teamA.toLowerCase()===teamB.toLowerCase()) return res.status(400).json({error:'CRICKET_FEED_TEAMS_INVALID'});
    const tournament = String(fixture?.tournament || live?.tournament || 'Cricket').slice(0,120);
    const format = cricketFeedFormat(fixture?.format || live?.matchFormat, tournament) || 'UNKNOWN';
    const row = {
      id, source_name:'blacff07/cricket-api', external_match_id:id, tournament, format,
      match_category:['DOMESTIC','LEAGUE'].includes(String(fixture?.category || '').toUpperCase())?'DOMESTIC':'INTERNATIONAL',
      team_a:teamA, team_b:teamB, venue:String(fixture?.venue || live?.venue || 'To be confirmed').slice(0,160),
      match_date:fixture?.match_date || live?.matchDate || indiaDateKey(),
      start_time:fixture?.start_time || null, overs_limit:cricketFormatOversLimit(format,tournament),
      team_a_squad:[], team_b_squad:[], team_a_players:[], team_b_players:[],
      status:'SCHEDULED', created_by:req.user!.id, updated_by:req.user!.id,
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
        if (['COMPLETED', 'CANCELLED'].includes(String(row.status).toUpperCase())) {
          try {
            await autoSettleProviderMatch(row);
          } catch (settlementError: any) {
            console.error('[cricket-auto-settlement] provider result settlement failed', {
              matchId: id, reason: settlementError?.message || String(settlementError),
            });
          }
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

/**
 * Poll final results for active provider LIVE matches and matches that still have
 * OPEN player bets. Fresh live snapshots from the main 3-second poller are reused;
 * the fallback score request runs only after the live snapshot becomes stale.
 * Provider score payloads remain transient and are never persisted as live scores.
 */
const openBetProviderMatchCursor = new OpenBetMatchCursor(1000);
// Keep an explicit final provider result in memory so a completed match is not
// fetched from the upstream API every minute while score-line markets remain open.
// On process restart, the result is fetched once again and repopulates this cache.
const providerFinalResultCache = new Map<string, any>();

export async function syncCricketOpenBetProviderResults(): Promise<{ openMatches: number; checked: number; completed: number; failures: number }> {
  // Walk active provider LIVE matches plus every match with OPEN bets in stable
  // pages. The cursor keeps unprocessed IDs in memory so the 40-match cap cannot
  // discard later live matches or repeatedly pin the poller to the first page.
  const matchIds = await openBetProviderMatchCursor.take(async (afterMatchId, limit) => {
    // Page provider-owned canonical fixtures first. Poll active LIVE matches even
    // without bets so every official final result is captured; also retain matches
    // with OPEN bets so scheduled-market refunds/settlement can be checked.
    const afterFilter = afterMatchId === null ? '' : `&id=gt.${encodeURIComponent(afterMatchId)}`;
    const providerMatches = await supabaseRequest<any[]>('GET',
      `cricket_matches?select=id,status&source_name=eq.blacff07%2Fcricket-api${afterFilter}&order=id.asc&limit=${limit}`);
    if (!providerMatches?.length) return [];
    const candidateIds = providerMatches.map((row: any) => String(row.id || '')).filter(Boolean);
    const idFilter = candidateIds.map(encodeURIComponent).join(',');
    const openIds = new Set<string>();
    // A busy match can have many OPEN bets. Page the matching bet references
    // by match_id so duplicate rows cannot hide later provider matches at the
    // REST row limit; advancing past the last ID is safe because it is already
    // represented in openIds.
    let afterOpenBetMatchId: string | null = null;
    while (true) {
      const afterBetFilter: string = afterOpenBetMatchId === null
        ? '' : `&match_id=gt.${encodeURIComponent(afterOpenBetMatchId)}`;
      const openBetRows: any[] = await supabaseRequest<any[]>('GET',
        `cricket_virtual_bets?select=match_id&status=eq.OPEN&match_id=in.(${idFilter})${afterBetFilter}&order=match_id.asc&limit=1000`);
      for (const row of openBetRows || []) {
        const openId = String(row.match_id || '');
        if (openId) openIds.add(openId);
      }
      if (!openBetRows || openBetRows.length < 1000) break;
      const lastOpenId: string = String(openBetRows[openBetRows.length - 1]?.match_id || '');
      if (!lastOpenId || (afterOpenBetMatchId !== null && lastOpenId <= afterOpenBetMatchId)) break;
      afterOpenBetMatchId = lastOpenId;
    }
    return providerMatches.map((row: any) => ({
      match_id: String(row.id || ''),
      has_open_bets: openIds.has(String(row.id || '')),
      is_live: ['LIVE', 'INNINGS_BREAK'].includes(String(row.status || '').toUpperCase()),
    }));
  }, 40);
  if (!matchIds.length) return { openMatches: 0, checked: 0, completed: 0, failures: 0 };

  const idFilter = matchIds.map((id) => encodeURIComponent(id)).join(',');
  const matches = await supabaseRequest<any[]>('GET',
    `cricket_matches?select=id,external_match_id,source_name,status,team_a,team_b,format,tournament,venue,match_date&id=in.(${idFilter})&source_name=eq.blacff07%2Fcricket-api&limit=40`);
  let checked = 0, completed = 0, failures = 0;
  const pending = [...(matches || [])];
  const recentSnapshots = await getCricketLiveScoreSnapshot().catch(() => []);
  const recentSnapshotById = new Map((recentSnapshots || []).map((snapshot:any) =>
    [String(snapshot.matchId || ''), snapshot]));
  const worker = async () => {
    while (pending.length) {
      const match = pending.shift();
      if (!match) return;
      const id = String(match.external_match_id || match.id || '');
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) continue;
      checked += 1;
      const cachedFinalResult = providerFinalResultCache.get(id);
      if (cachedFinalResult) {
        try {
          if (await retryCachedProviderFinalResult(providerFinalResultCache, id, autoSettleProviderMatch)) completed += 1;
        } catch (error: any) {
          failures += 1;
          console.warn('[cricket-auto-settlement] cached final-result retry failed', {
            matchId: id, reason: error?.message || String(error),
          });
        }
        continue;
      }
      const recent = recentSnapshotById.get(id) as any;
      const recentStatus = String(recent?.status || '').toUpperCase();
      const recentAt = Date.parse(String(recent?.updatedAt || ''));
      if (['LIVE', 'INNINGS_BREAK'].includes(recentStatus)
        && Number.isFinite(recentAt) && Date.now() - recentAt >= 0 && Date.now() - recentAt < 90_000) {
        // The 3-second live poll already fetched this score. Avoid a duplicate
        // upstream request; retry only if the live feed stops refreshing it.
        continue;
      }
      try {
        const payload = await requestBlacff07('match/result', id);
        const fixture = {
          id, match_id: id, title: `${match.team_a || ''} vs ${match.team_b || ''}`,
          team_a: match.team_a, team_b: match.team_b, teams: [match.team_a, match.team_b],
          match_format: match.format, format: match.format, tournament: match.tournament,
          venue: match.venue, match_date: match.match_date, status: match.status,
        };
        const row = normalizeBlacff07LiveScore(fixture, payload);
        if (!row || !['COMPLETED', 'CANCELLED'].includes(String(row.status).toUpperCase())) continue;
        // Only cache an explicit final result. A bare terminal status without
        // a winner/no-result decision remains eligible for a later provider retry.
        const resolution = resolveProviderMatchSettlement(row);
        if (!resolution) continue;
        const finalScore = providerFinalScoreSnapshot(row);
        if (resolution.kind === 'WINNER' && finalScore.innings.length < 2) {
          console.info('[cricket-auto-settlement] final scorecard incomplete; will retry provider lookup', {
            matchId: id, availableInnings: finalScore.innings.length,
          });
          continue;
        }
        providerFinalResultCache.set(id, row);
        const settled = await autoSettleProviderMatch(row);
        if (settled) completed += 1;
        console.info('[cricket-auto-settlement] open-bet final result checked', {
          matchId: id, status: row.status, settlementExecuted: settled,
        });
      } catch (error: any) {
        failures += 1;
        console.warn('[cricket-auto-settlement] open-bet result poll failed', {
          matchId: id, reason: error?.message || String(error),
        });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, pending.length) }, () => worker()));
  return { openMatches: matchIds.length, checked, completed, failures };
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
    const format = cricketFeedFormat(fixture.format, fixture.tournament) || 'UNKNOWN';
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
      status: 'SCHEDULED',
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

const providerLiveMatchMetadataCache = new Map<string, { row: any; expiresAt: number }>();
const PROVIDER_LIVE_MATCH_METADATA_TTL_MS = 5 * 60_000;

export async function syncCricketProviderLiveMatches(): Promise<void> {
  const cachedScores = await getCricketLiveScoreSnapshot();
  const actionable = (cachedScores || []).filter((score:any) =>
    ['LIVE', 'INNINGS_BREAK', 'COMPLETED', 'CANCELLED'].includes(String(score.status || '').toUpperCase()));
  if (!actionable.length) return;
  const matchIds = actionable.map((score:any) => String(score.matchId || '')).filter(Boolean);
  // Publish only canonical fixture metadata for fresh provider LIVE matches.
  // Scores, scorecards, probabilities and generated odds remain transient in
  // the backend cache; this metadata row lets the player use the same match ID
  // for the existing market and atomic bet endpoints.
  const now = Date.now();
  // Do not issue a metadata INSERT on every 3-second score tick. The five-minute
  // metadata cache suppresses duplicate publication after the first successful
  // lookup; failed/missing rows remain eligible for retry.
  const playerMetadataRows = buildProviderLiveMatchMetadataRows(actionable, indiaDateKey())
    .filter((row) => {
      const cached = providerLiveMatchMetadataCache.get(row.id);
      return !cached || cached.expiresAt <= now;
    });
  if (playerMetadataRows.length) {
    try {
      await supabaseRequest<any[]>('POST', 'cricket_matches?on_conflict=id', playerMetadataRows,
        'resolution=ignore-duplicates,return=minimal');
      console.info('[cricket-player-feed] provider live match metadata published', {
        count: playerMetadataRows.length,
      });
    } catch (error:any) {
      console.warn('[cricket-player-feed] provider live match metadata publication failed', {
        count: playerMetadataRows.length, reason:error?.message || String(error),
      });
    }
  }
  for (const [id, entry] of providerLiveMatchMetadataCache) {
    if (entry.expiresAt <= now && !matchIds.includes(id)) providerLiveMatchMetadataCache.delete(id);
  }
  // Fixture metadata changes rarely. Reuse it between score ticks and only
  // query Supabase for newly-live matches or expired metadata.
  const missingIds = matchIds.filter((id) => {
    const entry = providerLiveMatchMetadataCache.get(id);
    return !entry || entry.expiresAt <= now;
  });
  if (missingIds.length) {
    const matches = await supabaseRequest<any[]>('GET',
      buildProviderLiveMatchLookupPath(missingIds));
    for (const match of matches || []) {
      providerLiveMatchMetadataCache.set(String(match.id), {
        row: match, expiresAt: now + PROVIDER_LIVE_MATCH_METADATA_TTL_MS,
      });
    }
    const resolvedIds = new Set((matches || []).map((match:any) => String(match.id)));
    const unresolvedIds = missingIds.filter((id) => !resolvedIds.has(String(id)));
    if (unresolvedIds.length) {
      console.warn('[cricket-odds] canonical match metadata missing for live provider scores', {
        missingMatchIds: unresolvedIds,
      });
    }
  }
  for (const score of actionable) {
    const match:any = providerLiveMatchMetadataCache.get(String(score.matchId))?.row;
    if (!match) continue;
    const providerStatus = String(score.status || '').toUpperCase();
    if (['COMPLETED', 'CANCELLED'].includes(providerStatus)) {
      try {
        await autoSettleProviderMatch({
          ...score,
          external_match_id: String(score.matchId),
          team_a: score.teamA || match.team_a,
          team_b: score.teamB || match.team_b,
          innings_scores: score.inningsScores || [],
          score_text: score.scoreText || null,
          last_synced_at: score.updatedAt || null,
        });
      } catch (error:any) {
        console.warn('[cricket-result] final result persistence/settlement retry pending', {
          matchId: match.id, reason: error?.message || String(error),
        });
      }
      continue;
    }
    const canonicalStatus = String(match.status || '').toUpperCase();
    const canonicalTerminal = ['COMPLETED', 'FINISHED', 'RESULT', 'NO_RESULT', 'ABANDONED', 'CANCELLED', 'CANCELED'].includes(canonicalStatus);
    if (canonicalTerminal) continue;
    if (!['LIVE', 'INNINGS_BREAK'].includes(canonicalStatus)) {
      try {
        const updatedRows = await supabaseRequest<any[]>('PATCH',
          `cricket_matches?id=eq.${encodeURIComponent(String(match.id))}&status=eq.SCHEDULED`, {
            status: 'LIVE', updated_at: new Date().toISOString(),
          }, 'return=representation');
        if (updatedRows?.length) {
          match.status = 'LIVE';
          providerLiveMatchMetadataCache.set(String(match.id), {
            row: match, expiresAt: Date.now() + PROVIDER_LIVE_MATCH_METADATA_TTL_MS,
          });
          console.info('[cricket-lifecycle] provider match moved to LIVE', { matchId: match.id });
        }
      } catch (error:any) {
        console.warn('[cricket-lifecycle] live status persistence skipped', {
          matchId: match.id, reason: error?.message || String(error),
        });
      }
    }
    try { await refreshScoreDrivenMarketOdds({ ...match, status:'LIVE' }); }
    catch(error:any) {
      // The refresh gate records the attempt before pricing starts. If any
      // metadata/order-book read or pricing write fails, clear that attempt so
      // the next provider tick can retry immediately instead of waiting 60s.
      scoreDrivenOddsRefreshGate.clear(String(match.id));
      console.warn('[cricket-odds] automatic repricing skipped; retry enabled', { matchId:match.id, reason:error?.message || String(error) });
    }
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
    const cachedScores = await getCricketLiveScoreSnapshot();
    const score = cachedScores.find((item:any) => String(item.matchId) === String(req.params.matchId));
    return res.json({ match: publicMatch(rows[0], score), deliveries: [] });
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
    const [matches,markets,cachedScores]=await Promise.all([
      supabaseRequest<any[]>('GET',`cricket_matches?select=*&id=eq.${id}&limit=1`),
      supabaseRequest<any[]>('GET',`cricket_betting_markets?select=*&match_id=eq.${id}&limit=1`),
      getCricketLiveScoreSnapshot()
    ]);
    if(!matches?.[0])return res.status(404).json({error:'CRICKET_MATCH_NOT_FOUND'});
    const liveScore=(cachedScores||[]).find((score:any)=>String(score.matchId)===String(req.params.matchId));
    if(liveScore&&String(liveScore.status||'').toUpperCase()==='LIVE'){
      try { await refreshScoreDrivenMarketOdds(matches[0]); }
      catch(error:any){ console.warn('[cricket-odds] on-demand market refresh failed',{matchId:String(req.params.matchId),reason:error?.message||String(error)}); }
    }
    return res.json({
      match:publicMatch(matches[0],liveScore),
      market:markets?.[0]??null,
      // Return both generated markets from this instance's on-demand refresh.
      // The client must use these values before consulting another instance's cache.
      pricing:listProviderMarketOdds(String(req.params.matchId)),
    });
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
      const cachedScores=await getCricketLiveScoreSnapshot();
      const liveScore:any=(cachedScores||[]).find((score:any)=>String(score.matchId)===String(match.id));
      const effectiveStatus=String(liveScore?.status||match.status||'SCHEDULED').toUpperCase();
      // Manual odds may be saved while a live score feed is stale, but exchange
      // betting must remain suspended until the score timestamp is fresh.
      const exchangeConfig=resolveCricketExchangeMarketConfig(bettingOpen,effectiveStatus,liveScore?.updatedAt);
      const exchangeEnabled=exchangeConfig.enabled;
      const isLive=effectiveStatus==='LIVE'||effectiveStatus==='INNINGS_BREAK';
      const scoreAt=Date.parse(String(liveScore?.updatedAt||''));
      const existing=await supabaseRequest<any[]>('GET',
        `exchange_markets?select=id&sport=eq.CRICKET&event_id=eq.${encodeURIComponent(String(match.id))}&market_type=eq.MATCH_ODDS&limit=1`);
      const exchangePayload={...(existing?.[0]?.id?{}:{id:randomUUID()}),sport:'CRICKET',event_id:String(match.id),market_type:'MATCH_ODDS',selection_a:'A',selection_b:'B',
        status:'SUSPENDED',enabled:false,event_status:effectiveStatus,
        ...(isLive&&exchangeConfig.liveScoreFresh?{last_score_at:new Date(scoreAt).toISOString()}:{}),
        max_order_stake:'10000000',max_market_liability:'50000000',created_by:req.user!.id,updated_at:new Date().toISOString()};
      const saved=existing?.[0]?.id
        ? await supabaseRequest<any[]>('PATCH',`exchange_markets?id=eq.${encodeURIComponent(String(existing[0].id))}&select=*`,exchangePayload,'return=representation')
        : await supabaseRequest<any[]>('POST','exchange_markets?select=*',exchangePayload,'return=representation');
      exchangeMarket=saved?.[0]||null;
      if(exchangeMarket?.id){
        if(exchangeEnabled&&isLive){
          exchangeMarket=await supabaseRequest<any>('POST','rpc/exchange_set_market_status',{
            p_market_id:String(exchangeMarket.id),p_status:'IN_PLAY',p_actor_id:req.user!.id
          });
        }else{
          exchangeMarket=await supabaseRequest<any>('POST','rpc/exchange_configure_market',{
            p_market_id:String(exchangeMarket.id),p_enabled:exchangeEnabled,
            p_status:exchangeEnabled?'OPEN':'SUSPENDED',p_actor_id:req.user!.id
          });
        }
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
    let liveScoreSnapshot: Record<string, unknown> | null = null;
    if(marketType.startsWith('FANCY_')){
      const liveScores=await getCricketLiveScoreSnapshot();
      const liveScore=liveScores.find(row=>String(row.matchId)===String(req.params.matchId));
      if(!liveScore||String(liveScore.status||'').toUpperCase()!=='LIVE')
        return res.status(409).json({error:'CRICKET_LIVE_SCORE_UNAVAILABLE'});
      liveScoreSnapshot={
        status:liveScore.status,
        currentInnings:liveScore.currentInnings,
        legalBalls:liveScore.legalBalls,
        wickets:liveScore.wickets,
        updatedAt:liveScore.updatedAt,
      };
    }
    const result=await supabaseRequest<any>('POST','rpc/cricket_place_virtual_token_bet',{
      p_match_id:String(req.params.matchId),p_user_id:req.user!.id,p_selection:selection,p_side:side,p_stake:amount,
      p_idempotency_key:idempotencyKey,p_market_type:marketType,p_live_score_snapshot:liveScoreSnapshot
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