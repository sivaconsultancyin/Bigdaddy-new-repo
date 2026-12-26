import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Router, type Response } from 'express';
import { authenticateJWT, requireRole, AuthenticatedRequest } from '../middleware/auth.middleware';
import { UserRole } from '../../../shared/src/types';
import { parseSupabaseHttpsConfig } from '../db/supabase-https';
import { persistBlacff07FixtureWebhook } from './blacff07-fixture-sync';
import { fanOutCricketLiveScores, mergeProviderScorecardDetails, normalizeBlacff07LiveScore } from './blacff07-live-score-sync';
import { getCricketLiveScoreSnapshot } from './cricket-live-score-cache';
import { buildCachedFullScorecardResponse, buildCachedLiveScoreResponse } from './blacff07-scorecard-view';
import { syncCricketPlayerWindowFixtures, syncCricketProviderLiveMatches } from './cricket.routes';

export const blacff07CricketRouter = Router();
const MAX_WEBHOOK_CLOCK_SKEW_SECONDS = 300;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function supabaseCredentials() {
  const config = parseSupabaseHttpsConfig();
  if (!config.configured || !config.valid) throw new Error('CRICKET_DATABASE_NOT_CONFIGURED');
  return config.credentials;
}

async function callWebhookRpc(name: string, body: Record<string, unknown>): Promise<any> {
  const { url, apiKey } = supabaseCredentials();
  const response = await fetch(url + '/rest/v1/rpc/' + name, {
    method: 'POST',
    headers: { apikey: apiKey, Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(12000),
  });
  const raw = await response.text();
  if (!response.ok) throw new Error('CRICKET_WEBHOOK_RPC_' + name.toUpperCase() + '_HTTP_' + response.status + ':' + raw.slice(0, 300));
  try { return raw ? JSON.parse(raw) : null; } catch { return raw; }
}

function rpcScalar(value: any): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && value.length) return rpcScalar(value[0]);
  if (value && typeof value === 'object') {
    const first = Object.values(value)[0];
    return typeof first === 'string' ? first : String(first ?? '');
  }
  return String(value ?? '');
}

async function sendCachedMatchScore(matchId: string, res: Response, kind: 'live' | 'score') {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(matchId)) {
    return res.status(400).json({ error: 'CRICKET_PROVIDER_INVALID_MATCH_ID' });
  }
  try {
    const snapshots = await getCricketLiveScoreSnapshot();
    const snapshot = snapshots.find((item: any) => String(item.matchId ?? item.external_match_id ?? '') === matchId);
    if (!snapshot) return res.status(404).json({ error: 'CRICKET_PROVIDER_SCORE_NOT_CACHED', matchId });
    const response = kind === 'live' ? buildCachedLiveScoreResponse(snapshot) : buildCachedFullScorecardResponse(snapshot);
    return res.json({ provider: 'blacff07/cricket-api', ingestion: 'SIGNED_WEBHOOK_ONLY', ...response });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'CRICKET_PROVIDER_SCORE_CACHE_UNAVAILABLE';
    return res.status(503).json({ error: message });
  }
}

/** Signed provider-to-backend event receiver. No outbound request to Cricket API exists here. */
blacff07CricketRouter.post('/webhook', async (req, res) => {
  const requestId = String(req.get('x-request-id') || randomUUID());
  const secret = String(process.env.CRICKET_BLACFF07_WEBHOOK_SECRET || '').trim();
  if (!secret) return res.status(503).json({ error: 'CRICKET_WEBHOOK_NOT_CONFIGURED' });

  const timestamp = String(req.get('x-cricket-timestamp') || '');
  const signature = String(req.get('x-cricket-signature') || '');
  const encodedPayload = (req.body as { payload?: unknown } | null)?.payload;
  if (!/^\d{10}$/.test(timestamp) || !/^sha256=[a-f0-9]{64}$/i.test(signature)
      || typeof encodedPayload !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(encodedPayload)) {
    return res.status(401).json({ error: 'CRICKET_WEBHOOK_SIGNATURE_INVALID' });
  }
  const timestampSeconds = Number(timestamp);
  if (!Number.isSafeInteger(timestampSeconds)
      || Math.abs(Math.floor(Date.now() / 1000) - timestampSeconds) > MAX_WEBHOOK_CLOCK_SKEW_SECONDS) {
    return res.status(401).json({ error: 'CRICKET_WEBHOOK_TIMESTAMP_EXPIRED' });
  }
  const expected = createHmac('sha256', secret).update(timestamp + '.' + encodedPayload, 'ascii').digest();
  const supplied = Buffer.from(signature.slice('sha256='.length), 'hex');
  if (supplied.length !== expected.length || !timingSafeEqual(expected, supplied)) {
    return res.status(401).json({ error: 'CRICKET_WEBHOOK_SIGNATURE_INVALID' });
  }
  const decoded = Buffer.from(encodedPayload, 'base64');
  if (decoded.toString('base64') !== encodedPayload) return res.status(400).json({ error: 'CRICKET_WEBHOOK_ENVELOPE_INVALID' });

  let payload: any;
  try { payload = JSON.parse(decoded.toString('utf8')); }
  catch { return res.status(400).json({ error: 'CRICKET_WEBHOOK_PAYLOAD_INVALID' }); }
  if (!payload || typeof payload !== 'object' || !payload.fixture || typeof payload.fixture !== 'object') {
    return res.status(400).json({ error: 'CRICKET_WEBHOOK_PAYLOAD_INVALID' });
  }

  const eventType = String(payload.event_type || 'live_score').toLowerCase();
  if (!['fixture', 'live_score', 'scorecard'].includes(eventType)) {
    return res.status(400).json({ error: 'CRICKET_WEBHOOK_EVENT_TYPE_INVALID' });
  }
  const matchId = String(payload.match_id || payload.fixture.id || payload.fixture.match_id || '');
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(matchId)) return res.status(422).json({ error: 'CRICKET_WEBHOOK_MATCH_INVALID' });
  const eventId = UUID_PATTERN.test(String(payload.event_id || '')) ? String(payload.event_id) : randomUUID();
  const sequenceValue = Number(payload.sequence);
  const sequence = Number.isSafeInteger(sequenceValue) && sequenceValue > 0 ? sequenceValue : Math.floor(Date.now() / 1000);
  const payloadHash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');

  let claimed = false;
  try {
    const claim = rpcScalar(await callWebhookRpc('claim_cricket_provider_webhook_event', {
      p_event_id: eventId, p_match_id: matchId, p_sequence: sequence,
      p_event_type: eventType, p_payload_hash: payloadHash,
    }));
    if (claim === 'DUPLICATE' || claim === 'STALE') {
      return res.status(202).json({ accepted: true, duplicate: claim === 'DUPLICATE', stale: claim === 'STALE', eventId, matchId, sequence });
    }
    if (claim === 'IN_PROGRESS') return res.status(503).json({ error: 'CRICKET_WEBHOOK_EVENT_IN_PROGRESS', eventId });
    if (claim !== 'CLAIMED') return res.status(503).json({ error: 'CRICKET_WEBHOOK_EVENT_CLAIM_FAILED', claim });
    claimed = true;

    if (eventType === 'fixture') {
      const result = await persistBlacff07FixtureWebhook({
        ...payload.fixture,
        id: payload.fixture.id || payload.fixture.match_id || matchId,
      });
      await syncCricketPlayerWindowFixtures();
      await callWebhookRpc('complete_cricket_provider_webhook_event', {
        p_event_id: eventId, p_match_id: matchId, p_sequence: sequence,
      });
      return res.status(202).json({ accepted: true, eventId, matchId, sequence, ...result });
    }

    if (!payload.score || typeof payload.score !== 'object') {
      throw new Error('CRICKET_WEBHOOK_SCORE_INVALID');
    }
    const scoreTeams = Array.isArray(payload.score.teams)
      ? payload.score.teams.filter((team: unknown) => String(team ?? '').trim()) : [];
    const suppliedFixtureTeams = Array.isArray(payload.fixture.teams)
      ? payload.fixture.teams.filter((team: unknown) => String(team ?? '').trim()) : [];
    const fixtureTeams = suppliedFixtureTeams.length >= 2 ? suppliedFixtureTeams : scoreTeams;
    const webhookFixture = {
      ...payload.fixture,
      id: payload.fixture.id || payload.fixture.match_id || matchId,
      teams: fixtureTeams,
      title: payload.fixture.title || payload.fixture.name || payload.score.title,
      team_a: payload.fixture.team_a || payload.fixture.teamA || fixtureTeams[0],
      team_b: payload.fixture.team_b || payload.fixture.teamB || fixtureTeams[1],
    };
    const normalizedRow = normalizeBlacff07LiveScore(webhookFixture, { data: payload.score });
    if (!normalizedRow || String(normalizedRow.external_match_id) !== matchId) {
      throw new Error('CRICKET_WEBHOOK_MATCH_INVALID');
    }
    const previousSnapshots = await getCricketLiveScoreSnapshot().catch(() => []);
    const previous = previousSnapshots.find((item: any) =>
      String(item.matchId ?? item.external_match_id ?? '') === matchId);
    const row = mergeProviderScorecardDetails(normalizedRow, previous);
    const result = await fanOutCricketLiveScores([row]);
    if (result.failures.length) throw new Error('CRICKET_WEBHOOK_FANOUT_FAILED:' + result.failures.join(','));
    await syncCricketProviderLiveMatches();
    await callWebhookRpc('complete_cricket_provider_webhook_event', {
      p_event_id: eventId, p_match_id: matchId, p_sequence: sequence,
    });
    return res.status(202).json({
      accepted: true, requestId, eventId, matchId, sequence, eventType,
      uiClientsReached: result.uiClientsReached,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (claimed) {
      await callWebhookRpc('fail_cricket_provider_webhook_event', {
        p_event_id: eventId, p_match_id: matchId, p_error: message,
      }).catch((rpcError) => console.error('[cricket-webhook] failed to record event failure', rpcError));
    }
    console.error('[cricket-webhook] processing failed', { requestId, eventId, matchId, sequence, error: message });
    return res.status(503).json({ error: 'CRICKET_WEBHOOK_PROCESSING_FAILED', eventId });
  }
});

blacff07CricketRouter.get('/status', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), (_req, res) => {
  return res.json({
    provider: 'blacff07/cricket-api',
    mode: 'SIGNED_WEBHOOK_ONLY',
    outboundProviderRequests: false,
    webhookConfigured: Boolean(String(process.env.CRICKET_BLACFF07_WEBHOOK_SECRET || '').trim()),
    idempotency: 'POSTGRESQL_EVENT_ID_AND_PER_MATCH_SEQUENCE',
    scorePersistence: 'TRANSIENT_CACHE_ONLY',
  });
});

blacff07CricketRouter.post('/sync-fixtures', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), (_req, res) => {
  return res.status(410).json({ error: 'CRICKET_PROVIDER_PULL_DISABLED', message: 'Fixtures are pushed by the Cricket API webhook.' });
});

blacff07CricketRouter.get('/upcoming-matches', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req, res) => {
  try {
    const { url, apiKey } = supabaseCredentials();
    const query = new URLSearchParams({
      select: '*', source_name: 'eq.blacff07/cricket-api',
      order: 'match_date.asc,start_time.asc', limit: '2000',
    });
    const response = await fetch(url + '/rest/v1/cricket_fixtures?' + query.toString(), {
      headers: { apikey: apiKey, Authorization: 'Bearer ' + apiKey, Accept: 'application/json' },
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new Error('CRICKET_STORED_FIXTURES_HTTP_' + response.status);
    const rows = await response.json() as any[];
    const page = Math.min(100, Math.max(1, Number(req.query.page) || 1));
    const perPage = Math.min(50, Math.max(1, Number(req.query.per_page) || 50));
    const start = (page - 1) * perPage;
    return res.json({ provider: 'blacff07/cricket-api', data: {
      matches: rows.slice(start, start + perPage),
      pagination: { page, per_page: perPage, total: rows.length, total_pages: Math.ceil(rows.length / perPage) },
    } });
  } catch (error) {
    return res.status(503).json({ error: error instanceof Error ? error.message : 'CRICKET_STORED_FIXTURES_UNAVAILABLE' });
  }
});

blacff07CricketRouter.post('/sync-live-scores', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), (_req, res) => {
  return res.status(410).json({ error: 'CRICKET_PROVIDER_PULL_DISABLED', message: 'Scores arrive through signed webhooks.' });
});

blacff07CricketRouter.get('/live-matches', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (_req: AuthenticatedRequest, res) => {
  const snapshots = await getCricketLiveScoreSnapshot();
  const matches = snapshots.filter((row: any) => ['LIVE','INNINGS_BREAK'].includes(String(row.status || '').toUpperCase()))
    .map((row: any) => ({ id: String(row.matchId || row.external_match_id || ''),
      teams: [row.teamA, row.teamB].filter(Boolean), title: [row.teamA,row.teamB].filter(Boolean).join(' vs '),
      status: row.status, current_score: row.scoreText || null }));
  return res.json({ provider: 'blacff07/cricket-api', data: { matches } });
});

blacff07CricketRouter.get('/matches/:matchId/live', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req: AuthenticatedRequest, res) => {
  return sendCachedMatchScore(String(req.params.matchId), res, 'live');
});

blacff07CricketRouter.get('/matches/:matchId/score', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req: AuthenticatedRequest, res) => {
  return sendCachedMatchScore(String(req.params.matchId), res, 'score');
});

blacff07CricketRouter.get('/matches/:matchId/score/live', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req: AuthenticatedRequest, res) => {
  return sendCachedMatchScore(String(req.params.matchId), res, 'live');
});
