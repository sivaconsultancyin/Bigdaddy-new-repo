import { createClient, type RedisClientType } from 'redis';
import { parseSupabaseHttpsConfig } from '../db/supabase-https';

type CricketScore = Record<string, unknown>;
const CACHE_KEY = 'bigdaddy:cricket:live-scores:v1';
const MAX_SNAPSHOT_BYTES = 5 * 1024 * 1024;
const SCORECARD_DATABASE_FALLBACK_MAX_AGE_SECONDS = 24 * 60 * 60;
const LIVE_SCORE_STALE_AFTER_MS = 3 * 60 * 1000;

/**
 * Preserve last-known scorecard values, but never present an old LIVE status
 * as current. The database stale-score job uses the same three-minute window.
 */
function downgradeStaleLiveScores(rows: CricketScore[], now = Date.now()): CricketScore[] {
  return rows.map((row) => {
    if (!['LIVE','INNINGS_BREAK'].includes(String(row.status ?? '').toUpperCase())) return row;
    const timestampValue = Object.prototype.hasOwnProperty.call(row, 'updatedAt') ? row.updatedAt : row.last_synced_at;
    const timestamp = Date.parse(String(timestampValue ?? ''));
    const age = now - timestamp;
    if (Number.isFinite(timestamp) && age >= -2 * 60 * 1000 && age <= LIVE_SCORE_STALE_AFTER_MS) return row;
    return { ...row, status: 'UNKNOWN' };
  });
}

let memorySnapshot: CricketScore[] = [];
let memorySnapshotAt = 0;
let redisClient: RedisClientType | null = null;
let redisConnectPromise: Promise<void> | null = null;
let databaseFallbackPromise: Promise<CricketScore[]> | null = null;

function getRedisClient(): RedisClientType | null {
  const url = String(process.env.REDIS_URL || '').trim();
  if (!url) return null;
  if (!redisClient) {
    redisClient = createClient({
      url,
      socket: {
        connectTimeout: 1500,
        reconnectStrategy: (retries) => retries > 3 ? new Error('Redis reconnect limit reached') : Math.min(250 * Math.max(1, retries), 1000),
      },
    });
    redisClient.on('error', (error) => {
      console.warn('[cricket-cache] Redis unavailable; using fallback cache:', error.message);
    });
  }
  return redisClient;
}

async function ensureRedisConnected(client: RedisClientType): Promise<boolean> {
  if (client.isReady) return true;
  if (!redisConnectPromise) {
    redisConnectPromise = client.connect()
      .then(() => undefined)
      .catch((error) => {
        console.warn('[cricket-cache] Redis connection failed; using fallback cache:', error instanceof Error ? error.message : String(error));
        try { client.destroy(); } catch { /* Client may already be closed. */ }
        if (redisClient === client) redisClient = null;
      })
      .finally(() => { redisConnectPromise = null; });
  }
  await redisConnectPromise;
  return client.isReady;
}

function mergeIncomingScore(previous: CricketScore | undefined, incoming: CricketScore): CricketScore {
  if (!previous) return incoming;
  const merged: Record<string, any> = { ...previous };
  for (const [key, value] of Object.entries(incoming as Record<string, any>)) {
    // A missing provider timestamp must invalidate freshness, not inherit an old timestamp.
    if (key === 'updatedAt' && (value === null || value === undefined || value === '')) {
      merged[key] = null;
      continue;
    }
    if (value === null || value === undefined || value === '') continue;
    if (Array.isArray(value) && value.length === 0 && Array.isArray(merged[key]) && merged[key].length > 0) continue;
    if (key === 'raw_payload' && value && typeof value === 'object' && !Array.isArray(value)) {
      const oldPayload = merged.raw_payload && typeof merged.raw_payload === 'object' ? merged.raw_payload : {};
      merged.raw_payload = { ...oldPayload, ...value };
      if (oldPayload.predictions && (!value.predictions || Object.keys(value.predictions).length === 0)) {
        merged.raw_payload.predictions = oldPayload.predictions;
      }
      continue;
    }
    merged[key] = value;
  }
  return merged as CricketScore;
}

/**
 * Provider updates are incremental: merge by match ID and never clear other
 * cached matches because a poll returned only one match or an empty response.
 * A score is replaced only when a newer provider row for that same match arrives.
 */
export async function setCricketLiveScoreSnapshot(scores: CricketScore[]): Promise<void> {
  if (memorySnapshotAt === 0) await getCricketLiveScoreSnapshot();
  const byId = new Map<string, CricketScore>(memorySnapshot.map((row) => [String(row.matchId), row]));
  for (const incoming of scores) {
    const id = String(incoming.matchId || '').trim();
    if (!id) continue;
    byId.set(id, mergeIncomingScore(byId.get(id), incoming));
  }
  memorySnapshot = Array.from(byId.values()).slice(-200);
  memorySnapshotAt = Date.now();
  const client = getRedisClient();
  if (!client || !(await ensureRedisConnected(client))) return;
  try {
    const value = JSON.stringify(memorySnapshot);
    if (Buffer.byteLength(value, 'utf8') > MAX_SNAPSHOT_BYTES) {
      console.warn('[cricket-cache] Snapshot exceeded size limit; retained in memory only');
      return;
    }
    // No short TTL: keep the last known-good provider scores until the next
    // provider update replaces the corresponding match in this snapshot.
    await client.set(CACHE_KEY, value);
  } catch (error) {
    console.warn('[cricket-cache] Redis write failed; retained in memory:', error instanceof Error ? error.message : String(error));
  }
}

async function loadSnapshotFromDatabase(): Promise<CricketScore[]> {
  const config = parseSupabaseHttpsConfig();
  if (!config.configured || !config.valid) return [];
  const { url, apiKey } = config.credentials;
  const columns = 'external_match_id,status,team_a,team_b,runs,wickets,overs,legal_balls,run_rate,target,current_innings,innings_scores,score_text,batting_team,bowling_team,scorecard_available,scorecard_message,raw_payload,last_synced_at';
  const cutoff = new Date(Date.now() - SCORECARD_DATABASE_FALLBACK_MAX_AGE_SECONDS * 1000).toISOString();
  const statusFreshnessFilter = 'status=in.(LIVE,UNKNOWN,CANCELLED,COMPLETED)&last_synced_at=gte.' +
    encodeURIComponent(cutoff);
  const response = await fetch(
    url + '/rest/v1/cricket_provider_live_scores?select=' + columns +
      '&' + statusFreshnessFilter + '&order=last_synced_at.desc&limit=200',
    { headers: { apikey: apiKey, Authorization: 'Bearer ' + apiKey, Accept: 'application/json' }, signal: AbortSignal.timeout(8000) },
  );
  if (!response.ok) throw new Error('CRICKET_CACHE_DB_FALLBACK_HTTP_' + response.status);
  const rows = await response.json() as Array<Record<string, any>>;
  return rows.map((row) => ({
    matchId: String(row.external_match_id),
    teamA: row.team_a || null,
    teamB: row.team_b || null,
    status: String(row.status || 'UNKNOWN').toUpperCase(),
    runs: Number.isInteger(row.runs) ? row.runs : null,
    wickets: Number.isInteger(row.wickets) ? row.wickets : null,
    overs: row.overs == null ? null : String(row.overs),
    legalBalls: Number.isInteger(row.legal_balls) ? row.legal_balls : null,
    runRate: Number.isFinite(Number(row.run_rate)) ? Number(row.run_rate) : null,
    target: Number.isInteger(row.target) ? row.target : null,
    currentInnings: Number.isInteger(row.current_innings) ? row.current_innings : null,
    inningsScores: Array.isArray(row.innings_scores) ? row.innings_scores : [],
    scorecard: Array.isArray(row.innings_scores) ? row.innings_scores : [],
    scoreText: String(row.score_text || 'Score not available'),
    battingTeam: row.batting_team || null,
    bowlingTeam: row.bowling_team || null,
    scorecardAvailable: row.scorecard_available === true,
    scorecardMessage: row.scorecard_message || null,
    raw_payload: row.raw_payload && typeof row.raw_payload === 'object' ? row.raw_payload : null,
    matchFormat: row.raw_payload?.predictions?.match_format || null,
    winProbability: row.raw_payload?.predictions?.win_probability || null,
    ballByBall: Array.isArray(row.raw_payload?.predictions?.ball_by_ball) ? row.raw_payload.predictions.ball_by_ball : [],
    probabilityTimeline: Array.isArray(row.raw_payload?.predictions?.probability_timeline) ? row.raw_payload.predictions.probability_timeline : [],
    updatedAt: row.last_synced_at || null,
  }));
}

export async function getCricketLiveScoreSnapshot(): Promise<CricketScore[]> {
  const client = getRedisClient();
  if (client && await ensureRedisConnected(client)) {
    try {
      const cached = await client.get(CACHE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed)) {
          const refreshed = downgradeStaleLiveScores(parsed.slice(0, 200));
          memorySnapshot = refreshed;
          memorySnapshotAt = Date.now();
          // Persist status downgrade so another process/reconnect cannot keep
          // showing an expired LIVE marker from the old Redis value.
          if (JSON.stringify(parsed) !== JSON.stringify(refreshed)) {
            await client.set(CACHE_KEY, JSON.stringify(refreshed));
          }
          return memorySnapshot;
        }
      }
    } catch (error) {
      console.warn('[cricket-cache] Redis read failed; using last known-good snapshot:', error instanceof Error ? error.message : String(error));
    }
  }
  // Keep the last known-good in-process snapshot indefinitely; an empty or
  // temporarily unavailable provider response must never erase cached scores.
  if (memorySnapshotAt > 0) {
    memorySnapshot = downgradeStaleLiveScores(memorySnapshot);
    return memorySnapshot;
  }
  if (!databaseFallbackPromise) {
    databaseFallbackPromise = loadSnapshotFromDatabase()
      .then((rows) => {
        memorySnapshot = rows.slice(0, 200);
        memorySnapshotAt = Date.now();
        return memorySnapshot;
      })
      .catch((error) => {
        console.warn('[cricket-cache] Database snapshot fallback failed:', error instanceof Error ? error.message : String(error));
        // Negative-cache failures/empty results briefly to avoid a DB request per subscriber.
        memorySnapshot = [];
        memorySnapshotAt = Date.now();
        return memorySnapshot;
      })
      .finally(() => { databaseFallbackPromise = null; });
  }
  const rows = downgradeStaleLiveScores(await databaseFallbackPromise);
  memorySnapshot = rows;
  if (client && await ensureRedisConnected(client)) {
    try { await client.set(CACHE_KEY, JSON.stringify(rows)); } catch { /* DB and memory remain available. */ }
  }
  return rows;
}

export function resetCricketLiveScoreCacheForTests(): void {
  memorySnapshot = [];
  memorySnapshotAt = 0;
  databaseFallbackPromise = null;
}
