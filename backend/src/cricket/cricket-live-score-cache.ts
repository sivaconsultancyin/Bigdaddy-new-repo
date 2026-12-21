import { createClient, type RedisClientType } from 'redis';
import { parseSupabaseHttpsConfig } from '../db/supabase-https';

type CricketScore = Record<string, unknown>;
const CACHE_KEY = 'bigdaddy:cricket:live-scores:v1';
const CACHE_TTL_SECONDS = 30;
const MAX_SNAPSHOT_BYTES = 512 * 1024;
const SCORECARD_DATABASE_FALLBACK_MAX_AGE_SECONDS = 24 * 60 * 60;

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

export async function setCricketLiveScoreSnapshot(scores: CricketScore[]): Promise<void> {
  memorySnapshot = scores.slice(0, 200);
  memorySnapshotAt = Date.now();
  const client = getRedisClient();
  if (!client || !(await ensureRedisConnected(client))) return;
  try {
    const value = JSON.stringify(memorySnapshot);
    if (Buffer.byteLength(value, 'utf8') > MAX_SNAPSHOT_BYTES) {
      console.warn('[cricket-cache] Snapshot exceeded size limit; retained in memory only');
      return;
    }
    await client.set(CACHE_KEY, value, { EX: CACHE_TTL_SECONDS });
  } catch (error) {
    console.warn('[cricket-cache] Redis write failed; retained in memory:', error instanceof Error ? error.message : String(error));
  }
}

async function loadSnapshotFromDatabase(): Promise<CricketScore[]> {
  const config = parseSupabaseHttpsConfig();
  if (!config.configured || !config.valid) return [];
  const { url, apiKey } = config.credentials;
  const columns = 'external_match_id,status,runs,wickets,overs,legal_balls,run_rate,target,current_innings,innings_scores,score_text,batting_team,bowling_team,scorecard_available,scorecard_message,raw_payload,last_synced_at';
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
    status: String(row.status || 'UNKNOWN').toUpperCase(),
    runs: Number.isInteger(row.runs) ? row.runs : null,
    wickets: Number.isInteger(row.wickets) ? row.wickets : null,
    overs: row.overs == null ? null : String(row.overs),
    legalBalls: Number.isInteger(row.legal_balls) ? row.legal_balls : null,
    runRate: Number.isFinite(Number(row.run_rate)) ? Number(row.run_rate) : null,
    target: Number.isInteger(row.target) ? row.target : null,
    currentInnings: Number.isInteger(row.current_innings) ? row.current_innings : null,
    inningsScores: Array.isArray(row.innings_scores) ? row.innings_scores : [],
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
  if (memorySnapshotAt > 0 && Date.now() - memorySnapshotAt < CACHE_TTL_SECONDS * 1000) return memorySnapshot;
  const client = getRedisClient();
  if (client && await ensureRedisConnected(client)) {
    try {
      const cached = await client.get(CACHE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed)) {
          memorySnapshot = parsed.slice(0, 200);
          memorySnapshotAt = Date.now();
          return memorySnapshot;
        }
      }
    } catch (error) {
      console.warn('[cricket-cache] Redis read failed; trying database fallback:', error instanceof Error ? error.message : String(error));
    }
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
  const rows = await databaseFallbackPromise;
  if (client && await ensureRedisConnected(client)) {
    try { await client.set(CACHE_KEY, JSON.stringify(rows), { EX: CACHE_TTL_SECONDS }); } catch { /* DB and memory remain available. */ }
  }
  return rows;
}

export function resetCricketLiveScoreCacheForTests(): void {
  memorySnapshot = [];
  memorySnapshotAt = 0;
  databaseFallbackPromise = null;
}
