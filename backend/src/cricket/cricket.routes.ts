import { Router } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { authenticateJWT, requireRole, AuthenticatedRequest } from '../middleware/auth.middleware';
import { db } from '../db/storage';
import { parseSupabaseHttpsConfig } from '../db/supabase-https';
import { UserRole } from '../../../shared/src/types';
import { SYSTEM_WALLETS } from '../../../shared/src/constants';
import { backendWalletService } from '../services/wallet.service';
import { DEFAULT_MARKET_MARGIN_BPS, calculateLiquidityFairProbability, calculateScoreDrivenWinProbability, deriveCricketChaseTarget, normalizeCricketTeamName, normalizeWinProbabilityForOdds, selectCricketOddsProbability, parseProviderTeamAWinProbability, priceFancyMarket, priceStandardMarket, scoreDrivenFairOdds, validateCricketScoreSnapshot } from './odds-engine';
import { effectivePlayerCricketStatus, isCompletedByProviderInnings, resolveCricketExchangeMarketConfig } from './provider-live-status';
import { getCricketLiveScoreSnapshot, setCricketLiveScoreSnapshot } from './cricket-live-score-cache';
import { scheduledFixtureStartAt } from './scheduled-match-poller';
import { broadcastExchangeEvent, broadcastCricketFixtures } from '../services/realtime-ws.service';
import { getProviderMarketOdds, listProviderMarketOdds, setProviderMarketOdds } from './provider-market-odds-cache';
import { cricketFormatOversLimit, normalizeCricketFeedFormat } from './cricket-format';
import { executeProviderWinnerMarketSettlements, resolveProviderMatchSettlement } from './provider-match-settlement';
import { resolveSettlementActorId } from './settlement-actor';
import { ScoreDrivenOddsRefreshGate } from './score-driven-odds-refresh-gate';
import { ExchangeScoreHeartbeatGate } from './exchange-score-heartbeat-gate';
import { getCricketFixture, getCricketFixtures, upsertCricketFixtures } from '../sports/sports-push-cache';
import { normalizeBlacff07LiveScore, fanOutCricketLiveScores } from './blacff07-live-score-sync';
import { verifyDirectScorePushSignature } from './direct-score-push-auth';

export const cricketRouter = Router();

// Direct Cricket API -> BigDaddy backend POST. Score snapshots stay out of Supabase.
const directScoreFingerprints = new Map<string, string>();
const directScoreInFlight = new Set<string>();
const DIRECT_SCORE_FINGERPRINT_LIMIT = 2_000;

function verifyDirectScorePush(req: any): boolean {
  return verifyDirectScorePushSignature(
    req.rawBody,
    String(req.get('x-cricket-timestamp') || ''),
    String(req.get('x-cricket-signature') || ''),
    String(process.env.CRICKET_SCORE_PUSH_SECRET || '').trim(),
  );
}

cricketRouter.post('/score-update', async (req, res) => {
  const requestStartedAt = Date.now();
  const requestId = String(req.get('x-request-id') || req.get('x-correlation-id') || randomUUID()).slice(0, 128);
  console.info('[cricket-direct-score-push] request received', {
    requestId,
    method: 'POST',
    path: '/api/cricket/score-update',
    contentEncoding: String(req.get('content-encoding') || '').toLowerCase() || 'none',
  });
  res.on('finish', () => {
    const payload = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const rawMatchId = String(payload.match_id || '').trim();
    const loggedMatchId = /^[A-Za-z0-9_-]{1,80}$/.test(rawMatchId) ? rawMatchId : undefined;
    const loggedEventType = String(payload.event_type || '').trim().toLowerCase().slice(0, 40) || undefined;
    const contentLengthHeader = String(req.get('content-length') || '').trim();
    const compressedBytes = /^\d+$/.test(contentLengthHeader) ? Number(contentLengthHeader) : null;
    const rawBody: unknown = (req as any).rawBody;
    const uncompressedBytes = Buffer.isBuffer(rawBody)
      ? rawBody.length
      : typeof rawBody === 'string' ? Buffer.byteLength(rawBody, 'utf8') : null;
    console.info('[cricket-direct-score-push] request completed', {
      requestId,
      method: 'POST',
      path: '/api/cricket/score-update',
      statusCode: res.statusCode,
      outcome: res.statusCode >= 400 ? 'rejected' : 'accepted',
      durationMs: Date.now() - requestStartedAt,
      compressedBytes,
      uncompressedBytes,
      matchId: loggedMatchId,
      eventType: loggedEventType,
    });
  });
  if (String(req.get('content-encoding') || '').toLowerCase() !== 'gzip') {
    return res.status(415).json({ error: 'CRICKET_SCORE_PUSH_GZIP_REQUIRED' });
  }
  if (!verifyDirectScorePush(req)) {
    const configured = Boolean(String(process.env.CRICKET_SCORE_PUSH_SECRET || '').trim());
    return res.status(configured ? 401 : 503).json({
      error: configured ? 'CRICKET_SCORE_PUSH_SIGNATURE_INVALID' : 'CRICKET_SCORE_PUSH_NOT_CONFIGURED',
    });
  }
  const payload = req.body;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return res.status(400).json({ error: 'CRICKET_SCORE_PUSH_PAYLOAD_INVALID' });
  }
  const matchId = String(payload.match_id || '').trim();
  const eventType = String(payload.event_type || '').trim().toLowerCase();
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(matchId)) {
    return res.status(400).json({ error: 'CRICKET_SCORE_PUSH_MATCH_ID_INVALID' });
  }

  if (eventType === 'match_started') {
    const teamA = String(payload.team_a || '').trim();
    const teamB = String(payload.team_b || '').trim();
    if (!teamA || !teamB || teamA.length > 100 || teamB.length > 100 || teamA.toLowerCase() === teamB.toLowerCase()) {
      return res.status(400).json({ error: 'CRICKET_SCORE_PUSH_TEAMS_INVALID' });
    }
    const accepted = upsertCricketFixtures([{
      id: matchId, team_a: teamA, team_b: teamB, teams: [teamA, teamB],
      title: teamA + ' vs ' + teamB, status: 'SCHEDULED', format: 'UNKNOWN',
    }]);
    if (!accepted) return res.status(422).json({ error: 'CRICKET_SCORE_PUSH_FIXTURE_REJECTED' });
    await setCricketLiveScoreSnapshot([{
      matchId, teamA, teamB, status: 'SCHEDULED', updatedAt: null,
    }]);
    broadcastCricketFixtures(getCricketFixtures());
    return res.status(202).json({ accepted: true, eventType, matchId });
  }

  if (eventType !== 'live_score') {
    return res.status(400).json({ error: 'CRICKET_SCORE_PUSH_EVENT_TYPE_INVALID' });
  }
  let fixture = getCricketFixture(matchId);
  if (!fixture) {
    const cached = await getCricketLiveScoreSnapshot();
    const started = cached.find((row: any) => String(row.matchId || '') === matchId);
    if (started?.teamA && started?.teamB) {
      upsertCricketFixtures([{
        id: matchId, team_a: started.teamA, team_b: started.teamB,
        teams: [started.teamA, started.teamB], title: String(started.teamA) + ' vs ' + String(started.teamB),
        status: started.status || 'SCHEDULED', format: started.matchFormat || 'UNKNOWN',
      }]);
      fixture = getCricketFixture(matchId);
    }
  }
  if (!fixture) return res.status(409).json({ error: 'CRICKET_SCORE_PUSH_START_REQUIRED', matchId });
  const scoreText = String(payload.score || '').trim();
  if (!scoreText || scoreText.length > 80) return res.status(400).json({ error: 'CRICKET_SCORE_PUSH_SCORE_INVALID' });

  const scoreInput = {
    status: 'LIVE',
    current_score: scoreText,
    run_rate: payload.run_rate ?? null,
    wicket_rate: payload.wicket_rate ?? null,
    strike_rate: payload.strike_rate ?? null,
    win_probability: payload.win_probability ?? null,
  };
  const normalized = normalizeBlacff07LiveScore(fixture, { data: scoreInput });
  if (!normalized) return res.status(422).json({ error: 'CRICKET_SCORE_PUSH_SCORE_INVALID' });

  const fingerprint = createHash('sha256').update(JSON.stringify({
    match_id: matchId, score: payload.score, run_rate: payload.run_rate ?? null,
    wicket_rate: payload.wicket_rate ?? null, strike_rate: payload.strike_rate ?? null,
    win_probability: payload.win_probability ?? null,
  })).digest('hex');
  if (directScoreFingerprints.get(matchId) === fingerprint || directScoreInFlight.has(matchId + ':' + fingerprint)) {
    return res.status(202).json({ accepted: true, duplicate: true, matchId });
  }

  directScoreInFlight.add(matchId + ':' + fingerprint);
  let result: Awaited<ReturnType<typeof fanOutCricketLiveScores>>;
  try {
    result = await fanOutCricketLiveScores([normalized]);
  } finally {
    directScoreInFlight.delete(matchId + ':' + fingerprint);
  }
  if (result.staleIgnored) return res.status(202).json({ accepted: true, stale: true, matchId });
  if (result.failures.length) return res.status(503).json({ error: 'CRICKET_SCORE_PUSH_FANOUT_FAILED' });
  directScoreFingerprints.delete(matchId);
  directScoreFingerprints.set(matchId, fingerprint);
  while (directScoreFingerprints.size > DIRECT_SCORE_FINGERPRINT_LIMIT) {
    const oldest = directScoreFingerprints.keys().next().value;
    if (!oldest) break;
    directScoreFingerprints.delete(oldest);
  }
  try {
    await processCricketProviderPush(matchId);
  } catch (error) {
    console.warn('[cricket-direct-score-push] odds refresh skipped', {
      matchId, reason: error instanceof Error ? error.message : String(error),
    });
  }
  return res.status(202).json({
    accepted: true, matchId, uiClientsReached: result.uiClientsReached,
  });
});



function getCredentials() {
  const config = parseSupabaseHttpsConfig();
  if (!config.configured || !config.valid) throw new Error('CRICKET_DATABASE_NOT_CONFIGURED');
  return config.credentials;
}

async function supabaseRequest<T>(method: 'GET'|'POST'|'PATCH', path: string, body?: unknown, prefer?: string): Promise<T> {
  if (method === 'GET') throw new Error('CRICKET_DATABASE_GET_DISABLED');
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

  const context = await supabaseRequest<any>('POST', 'rpc/cricket_get_provider_settlement_context', {
    p_match_id: matchId,
  });
  const match = context?.match || {};
  const teamA = String(match.team_a || row.team_a || row.teamA || '');
  const teamB = String(match.team_b || row.team_b || row.teamB || '');
  const marketTypes: string[] = Array.isArray(context?.marketTypes)
    ? [...new Set((context.marketTypes as unknown[]).map((marketType) => String(marketType || '').toUpperCase()))]
    : [];
  const exchangeMarket = context?.exchangeMarket || null;
  if (!teamA || !teamB || (!match.id && !exchangeMarket && marketTypes.length === 0)) {
    console.info('[cricket-auto-settlement] no durable bet or exchange market reference exists; skipped', { matchId });
    return false;
  }

  let outcome: 'A' | 'B' | 'VOID' = 'VOID';
  if (resolution.kind === 'WINNER') {
    const winnerKey = resolution.winner.toLowerCase().replace(/[^a-z0-9]/g, '');
    const teamAKey = teamA.toLowerCase().replace(/[^a-z0-9]/g, '');
    const teamBKey = teamB.toLowerCase().replace(/[^a-z0-9]/g, '');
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
  const encodedId = encodeURIComponent(matchId);
  if (match.id && !match.result_confirmed_at) {
    await supabaseRequest<any>('PATCH', `cricket_matches?id=eq.${encodedId}&result_confirmed_at=is.null`, {
      status: canonicalStatus,
      winner_team: resolution.kind === 'WINNER' ? resolution.winner : null,
      provider_result: String(resolution.providerResult || '').slice(0, 500),
      final_score: finalScore,
      result_confirmed_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }, 'return=minimal');
  }

  const tossWinnerKey = String(match.toss_winner || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const teamAKey = teamA.toLowerCase().replace(/[^a-z0-9]/g, '');
  const teamBKey = teamB.toLowerCase().replace(/[^a-z0-9]/g, '');
  const canSettleToss = resolution.kind === 'VOID'
    || (Boolean(tossWinnerKey) && (tossWinnerKey === teamAKey || tossWinnerKey === teamBKey));
  const hasSettleableVirtualWinnerBets = marketTypes.some((marketType) =>
    ['MATCH_ODDS', 'BOOKMAKER'].includes(marketType)
      || (marketType === 'TOSS' && canSettleToss));
  const virtualSettlementActorId = hasSettleableVirtualWinnerBets
    ? String(context?.actorId || '')
    : null;
  if (hasSettleableVirtualWinnerBets && !virtualSettlementActorId) {
    console.warn('[cricket-auto-settlement] no active settlement actor is available', { matchId });
    return false;
  }

  const virtualSettlement = await executeProviderWinnerMarketSettlements({
    resolution, teamA, teamB,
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

  const exchangeMarketId = exchangeMarket?.id;
  if (exchangeMarketId) {
    // The context RPC resolves a valid active user ID; provider/system IDs
    // never reach settlement RPCs whose actor columns reference users.id.
    const settlementActorId = String(context?.actorId || '');
    if (!settlementActorId) throw new Error('CRICKET_SETTLEMENT_ACTOR_UNAVAILABLE');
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
    wicketRate: liveScore?.wicketRate ?? null, strikeRate: liveScore?.strikeRate ?? null,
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

  // Exchange market identity is managed through POST RPCs; never GET market rows.
  const metadata: ProviderOddsMetadata = {
    expiresAt: now + PROVIDER_ODDS_METADATA_TTL_MS,
    exchangeId: null,
    exchangeEnabled: false,
    exchangeStatus: 'SUSPENDED',
  };
  pruneProviderOddsMetadataCache(now);
  providerOddsMetadataCache.set(key, metadata);
  return metadata;
}

// Keep the exchange's 20-second stale-score guard fresh while avoiding per-ball repricing churn.
const scoreDrivenOddsRefreshGate = new ScoreDrivenOddsRefreshGate(10_000);
// The exchange rejects orders when its persisted score timestamp is older than
// 20 seconds. Keep a 15-second heartbeat while avoiding one metadata write per
// provider score push (normally every 3 seconds).
const exchangeScoreHeartbeatGate = new ExchangeScoreHeartbeatGate(15_000);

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
  // Odds are generated from the provider probability / score model only.
  // Exchange order-book reads are intentionally excluded from the backend feed path.
  const liquidityQuotes: any[] = [];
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
  if(exchangeScoreHeartbeatGate.shouldRefresh(String(match.id),Date.now())){
    try{
      const exchangeMarket=await supabaseRequest<any>('POST','rpc/exchange_upsert_sport_market',{
        p_market_id:randomUUID(),p_sport:'CRICKET',p_event_id:String(match.id),p_market_type:'MATCH_ODDS',
        p_selection_a:'A',p_selection_b:'B',p_event_status:'LIVE',p_enabled:true,
        p_last_score_at:updatedAt,p_actor_id:null
      });
      const exchangeId=exchangeMarket?.id ? String(exchangeMarket.id) : null;
      if(exchangeId){
        oddsMetadata.exchangeId=exchangeId;
        oddsMetadata.exchangeEnabled=exchangeMarket?.enabled===true;
        oddsMetadata.exchangeStatus=String(exchangeMarket?.status||'SUSPENDED').toUpperCase();
        const matchOdds=getProviderMarketOdds(String(match.id),'MATCH_ODDS');
        broadcastExchangeEvent(exchangeId,{
          type:'exchange:update',event:'FAIR_ODDS_UPDATED',sequence:null,
          fairOdds:matchOdds?{probabilityA:matchOdds.probabilityA,
            fairOddsA:matchOdds.effectiveOdds.backA,fairOddsB:matchOdds.effectiveOdds.backB,
            source:matchOdds.source}:null,
          serverTime:Date.now()
        });
      }
    }catch(error:any){
      exchangeScoreHeartbeatGate.clear(String(match.id));
      console.error('[cricket-odds] backend pricing generated but exchange market metadata update failed; retrying next provider tick:',error?.message||String(error));
      throw error;
    }
  }
  console.info('[cricket-odds] backend odds cache refreshed', {
    matchId:String(match.id),probabilityA:rawProbabilityA,source:pricingSource,marketTypes:['MATCH_ODDS','BOOKMAKER'],
    updatedAt
  });
  return updated;
}

/** Process a signed provider push without polling either the provider or Supabase. */
export async function processCricketProviderPush(matchId: string): Promise<boolean> {
  const match = getCricketFixture(matchId);
  if (!match) return false;
  const scores = await getCricketLiveScoreSnapshot();
  const score: any = scores.find((row: any) => String(row.matchId || row.external_match_id || '') === String(matchId));
  if (!score) return false;
  const status = String(score.status || '').toUpperCase();
  if (['COMPLETED', 'CANCELLED', 'ABANDONED', 'NO_RESULT'].includes(status)) {
    return autoSettleProviderMatch({
      ...score,
      external_match_id: String(matchId),
      team_a: match.team_a || score.teamA,
      team_b: match.team_b || score.teamB,
      innings_scores: score.inningsScores || score.innings_scores || [],
      score_text: score.scoreText || score.score_text || null,
      last_synced_at: score.updatedAt || null,
    });
  }
  if (['LIVE', 'INNINGS_BREAK'].includes(status)) {
    return refreshScoreDrivenMarketOdds({
      ...match, id: String(matchId), team_a: match.team_a || score.teamA,
      team_b: match.team_b || score.teamB, format: match.format || score.matchFormat,
      tournament: match.tournament || score.tournament,
    });
  }
  return false;
}

// Cricket Admin identities authenticate through the standard username/password login.

cricketRouter.get('/fixtures', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req, res) => {
  const fromDate = String(req.query.from_date || '').trim();
  const month = String(req.query.month || new Date().toISOString().slice(0, 7));
  const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value + 'T00:00:00Z'));
  if (fromDate && !validDate(fromDate)) return res.status(400).json({ error: 'INVALID_FIXTURE_FROM_DATE' });
  if (!fromDate && !/^\d{4}-\d{2}$/.test(month)) return res.status(400).json({ error: 'INVALID_FIXTURE_MONTH' });
  const fixtures = getCricketFixtures()
    .filter((row: any) => String(row.status).toUpperCase() === 'SCHEDULED')
    .filter((row: any) => fromDate ? String(row.match_date || '') >= fromDate : String(row.match_date || '').startsWith(month))
    .map((row: any) => ({
      id: row.fixture_key, tournament: row.tournament, category: row.category, format: row.format,
      teamA: row.team_a, teamB: row.team_b, matchDate: row.match_date, endDate: row.end_date,
      startTime: row.start_time, timeZone: row.time_zone, venue: row.venue,
      sourceName: row.source_name, sourceUrl: row.source_url, status: row.status,
    }));
  return res.json({ fixtures, fromDate: fromDate || month + '-01', source: 'provider_push_cache' });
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
  const cachedScores = await getCricketLiveScoreSnapshot();
  const scoreByMatchId = new Map((cachedScores || []).map((score: any) => [String(score.matchId), score]));
  const matches = getCricketFixtures().map((row: any) => {
    const score: any = scoreByMatchId.get(String(row.id));
    return {
      fixtureKey: row.fixture_key,
      tournament: row.tournament || 'Cricket',
      format: row.format || 'UNKNOWN',
      matchCategory: row.category || 'INTERNATIONAL',
      teamA: row.team_a, teamB: row.team_b, venue: row.venue,
      matchDate: row.match_date || '', startTime: row.start_time || null,
      status: effectivePlayerMatchStatus(row, score),
      scoreText: score?.scoreText || score?.score_text || null,
      overs: score?.overs || null, battingTeam: score?.battingTeam || null,
      updatedAt: score?.updatedAt || row.updated_at || null,
      created: false, matchId: row.id,
      oversLimit: cricketFormatOversLimit(row.format, row.tournament),
    };
  });
  return res.json({ matches, source: 'provider_push_cache' });
});

cricketRouter.post('/matches/from-feed', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req: AuthenticatedRequest, res) => {
  const fixtureKey = String(req.body?.fixtureKey || '').trim();
  if (!/^blacff07-[A-Za-z0-9_-]{1,80}$/.test(fixtureKey)) return res.status(400).json({ error: 'INVALID_CRICKET_FEED_FIXTURE' });
  const id = fixtureKey.slice('blacff07-'.length);
  const fixture = getCricketFixture(id);
  if (!fixture) return res.status(404).json({ error: 'CRICKET_FEED_MATCH_NOT_FOUND' });
  const live: any = (await getCricketLiveScoreSnapshot()).find((row: any) => String(row.matchId) === id) || null;
  const teamA = String(fixture.team_a || live?.teamA || '').trim();
  const teamB = String(fixture.team_b || live?.teamB || '').trim();
  if (!teamA || !teamB || teamA.toLowerCase() === teamB.toLowerCase()) {
    return res.status(400).json({ error: 'CRICKET_FEED_TEAMS_INVALID' });
  }
  const tournament = String(fixture.tournament || live?.tournament || 'Cricket').slice(0, 120);
  const format = cricketFeedFormat(fixture.format || live?.matchFormat, tournament) || 'UNKNOWN';
  const row = {
    id, source_name: 'blacff07/cricket-api', external_match_id: id, tournament, format,
    match_category: ['DOMESTIC', 'LEAGUE'].includes(String(fixture.category || '').toUpperCase()) ? 'DOMESTIC' : 'INTERNATIONAL',
    team_a: teamA, team_b: teamB, venue: String(fixture.venue || live?.venue || 'To be confirmed').slice(0, 160),
    match_date: fixture.match_date || live?.matchDate || indiaDateKey(),
    start_time: fixture.start_time || null, overs_limit: cricketFormatOversLimit(format, tournament),
    team_a_squad: [], team_b_squad: [], team_a_players: [], team_b_players: [],
    status: String(fixture.status || 'SCHEDULED').toUpperCase(),
    created_by: req.user!.id, updated_by: req.user!.id,
  };
  try {
    await supabaseRequest<any>('POST', 'cricket_matches?on_conflict=id', row, 'resolution=ignore-duplicates,return=minimal');
    upsertCricketFixtures([fixture]);
    db.logAudit({
      actorId: req.user!.id, actorUsername: req.user!.username, actorRole: req.user!.role,
      action: 'CRICKET_FEED_MATCH_LINKED', targetType: 'CRICKET_MATCH', targetId: id,
      details: { fixtureKey, teamA, teamB, format, status: row.status },
    });
    return res.status(201).json({ match: publicMatch(row, live), alreadyCreated: false });
  } catch (error: any) {
    if (Number(error?.status) === 409) return res.json({ match: publicMatch(row, live), alreadyCreated: true });
    return res.status(503).json({ error: error.message || 'CRICKET_FEED_MATCH_CREATE_FAILED' });
  }
});

cricketRouter.get('/matches', async (_req, res) => {
  const today = indiaDateKey();
  const now = Date.now();
  const cachedScores = await getCricketLiveScoreSnapshot();
  const scoreByMatchId = new Map((cachedScores || []).map((score: any) => [String(score.matchId), score]));
  const terminalStatuses = ['COMPLETED', 'FINISHED', 'RESULT', 'ABANDONED', 'CANCELLED', 'NO_RESULT'];
  const playerMatches = getCricketFixtures().filter((row: any) => {
    const score = scoreByMatchId.get(String(row.id));
    const status = effectivePlayerMatchStatus(row, score);
    if (terminalStatuses.includes(status) || ['LIVE', 'INNINGS_BREAK'].includes(status)) return true;
    if (status !== 'SCHEDULED' || !row.match_date || String(row.match_date) < today) return false;
    const startsAt = scheduledFixtureStartAt(row);
    return startsAt === null || startsAt >= now - 6 * 60 * 60 * 1000;
  }).map((row: any) => publicMatch(row, scoreByMatchId.get(String(row.id))));
  playerMatches.sort((a: any, b: any) => {
    const terminal = (status: any) => terminalStatuses.includes(String(status || '').toUpperCase()) ? 1 : 0;
    if (terminal(a.status) !== terminal(b.status)) return terminal(a.status) - terminal(b.status);
    const left = new Date(`${a.matchDate || '9999-12-31'}T${a.startTime || '23:59:59'}+05:30`).getTime();
    const right = new Date(`${b.matchDate || '9999-12-31'}T${b.startTime || '23:59:59'}+05:30`).getTime();
    return left - right;
  });
  return res.json({ matches: playerMatches, playerWindowHours: 24, source: 'provider_push_cache' });
});

cricketRouter.get('/matches/:matchId', async (req, res) => {
  const match = getCricketFixture(String(req.params.matchId));
  if (!match) return res.status(404).json({ error: 'CRICKET_MATCH_NOT_FOUND' });
  const cachedScores = await getCricketLiveScoreSnapshot();
  const score = cachedScores.find((item: any) => String(item.matchId) === String(req.params.matchId));
  return res.json({ match: publicMatch(match, score), deliveries: [] });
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
cricketRouter.get('/matches/:matchId/market', authenticateJWT, async (req: AuthenticatedRequest, res) => {
  const id = String(req.params.matchId);
  const match = getCricketFixture(id);
  if (!match) return res.status(404).json({ error: 'CRICKET_MATCH_NOT_FOUND' });
  const cachedScores = await getCricketLiveScoreSnapshot();
  const liveScore = (cachedScores || []).find((score: any) => String(score.matchId) === id);
  return res.json({
    match: publicMatch(match, liveScore),
    market: null,
    pricing: listProviderMarketOdds(id),
    source: 'transient_backend_cache',
  });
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
      const match=getCricketFixture(String(req.params.matchId));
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
      exchangeMarket=await supabaseRequest<any>('POST','rpc/exchange_upsert_sport_market',{
        p_market_id:randomUUID(),p_sport:'CRICKET',p_event_id:String(match.id),p_market_type:'MATCH_ODDS',
        p_selection_a:'A',p_selection_b:'B',p_event_status:effectiveStatus,p_enabled:false,
        p_last_score_at:isLive&&exchangeConfig.liveScoreFresh?new Date(scoreAt).toISOString():null,
        p_actor_id:req.user!.id
      });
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
    const match=getCricketFixture(String(req.params.matchId));
    if(!match)return res.status(404).json({error:'CRICKET_MATCH_NOT_FOUND'});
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
cricketRouter.get('/my-bets', authenticateJWT, async (req: AuthenticatedRequest, res) => {
  try {
    const rows = await supabaseRequest<any[]>('POST', 'rpc/cricket_list_player_bets', { p_user_id: String(req.user!.id) });
    return res.json({ bets: rows || [] });
  } catch (error: any) {
    return res.status(503).json({ error: error.message || 'CRICKET_BET_HISTORY_UNAVAILABLE' });
  }
});

cricketRouter.get('/matches/:matchId/bets', authenticateJWT, async(req:AuthenticatedRequest,res)=>{
  try{
    const includeAll=req.user!.role===UserRole.OWNER||req.user!.role===UserRole.CRICKET_ADMIN;
    const rows=await supabaseRequest<any[]>('POST','rpc/cricket_list_bets',{
      p_match_id:String(req.params.matchId),p_user_id:String(req.user!.id),p_include_all:includeAll
    });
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
      exchangeSettlement=await supabaseRequest<any>('POST','rpc/exchange_settle_sport_event',{
        p_sport:'CRICKET',p_event_id:String(req.params.matchId),p_outcome:outcome,p_actor_id:req.user!.id,
        p_idempotency_key:`CRICKET_EXCHANGE_SETTLE_${String(req.params.matchId)}_${outcome}`
      });
      if(exchangeSettlement?.marketId){
        broadcastExchangeEvent(String(exchangeSettlement.marketId),{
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