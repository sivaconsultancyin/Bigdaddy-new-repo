import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { authenticateJWT, requireRole, AuthenticatedRequest } from '../middleware/auth.middleware';
import { UserRole } from '../../../shared/src/types';
import { getBlacff07Config, requestBlacff07 } from './blacff07-cricket-provider';
import { fanOutCricketLiveScores, mergeProviderScorecardDetails, normalizeBlacff07LiveScore, syncBlacff07LiveScores } from './blacff07-live-score-sync';
import { syncBlacff07Fixtures } from './blacff07-fixture-sync';
import { getCricketLiveScoreSnapshot } from './cricket-live-score-cache';
import { buildCachedFullScorecardResponse, buildCachedLiveScoreResponse } from './blacff07-scorecard-view';
import { upsertCricketFixtures } from '../sports/sports-push-cache';

export const blacff07CricketRouter = Router();

const MAX_WEBHOOK_CLOCK_SKEW_SECONDS = 300;

/**
 * Provider-to-backend score push. This endpoint intentionally uses HMAC
 * authentication rather than player/admin JWT; the provider is a service.
 */
blacff07CricketRouter.post('/webhook', async (req, res) => {
  const requestId = String(req.get('x-request-id') || randomUUID());
  console.info('[cricket-webhook] request received', { requestId, contentLength: req.get('content-length') || 'unknown' });
  const secret = String(process.env.CRICKET_BLACFF07_WEBHOOK_SECRET || '').trim();
  if (!secret) return res.status(503).json({ error: 'CRICKET_WEBHOOK_NOT_CONFIGURED' });

  const timestamp = String(req.get('x-cricket-timestamp') || '');
  const signature = String(req.get('x-cricket-signature') || '');
  if (!/^\d{10}$/.test(timestamp) || !/^sha256=[a-f0-9]{64}$/i.test(signature)) {
    return res.status(401).json({ error: 'CRICKET_WEBHOOK_SIGNATURE_INVALID' });
  }
  const timestampSeconds = Number(timestamp);
  if (!Number.isSafeInteger(timestampSeconds) ||
      Math.abs(Math.floor(Date.now() / 1000) - timestampSeconds) > MAX_WEBHOOK_CLOCK_SKEW_SECONDS) {
    return res.status(401).json({ error: 'CRICKET_WEBHOOK_TIMESTAMP_EXPIRED' });
  }

  const encodedPayload = (req.body as { payload?: unknown } | null)?.payload;
  if (typeof encodedPayload !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(encodedPayload)) {
    return res.status(400).json({ error: 'CRICKET_WEBHOOK_ENVELOPE_INVALID' });
  }
  const expected = createHmac('sha256', secret).update(timestamp + '.' + encodedPayload, 'ascii').digest();
  const supplied = Buffer.from(signature.slice('sha256='.length), 'hex');
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return res.status(401).json({ error: 'CRICKET_WEBHOOK_SIGNATURE_INVALID' });
  }

  console.info('[cricket-webhook] signature verified', { requestId });

  const decoded = Buffer.from(encodedPayload, 'base64');
  if (decoded.toString('base64') !== encodedPayload) {
    return res.status(400).json({ error: 'CRICKET_WEBHOOK_ENVELOPE_INVALID' });
  }
  let payload: { fixture?: Record<string, any>; score?: Record<string, any>; fixtures?: Record<string, any>[]; match_id?: string; type?: string };
  try {
    payload = JSON.parse(decoded.toString('utf8'));
  } catch {
    return res.status(400).json({ error: 'CRICKET_WEBHOOK_PAYLOAD_INVALID' });
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return res.status(400).json({ error: 'CRICKET_WEBHOOK_PAYLOAD_INVALID' });
  }

  // Fixture publication is transient and push-only. It never writes fixtures
  // or canonical match rows to Supabase.
  if (Array.isArray(payload.fixtures)) {
    const accepted = upsertCricketFixtures(payload.fixtures);
    if (payload.fixtures.length && accepted === 0) {
      return res.status(422).json({ error: 'CRICKET_WEBHOOK_FIXTURES_INVALID' });
    }
    return res.status(202).json({ accepted: true, fixturesAccepted: accepted, requestId });
  }
  if (payload.fixture && typeof payload.fixture === 'object' && !payload.score) {
    const accepted = upsertCricketFixtures([payload.fixture]);
    if (!accepted) return res.status(422).json({ error: 'CRICKET_WEBHOOK_FIXTURE_INVALID' });
    return res.status(202).json({ accepted: true, fixturesAccepted: accepted, requestId });
  }
  if (!payload.fixture || !payload.score || typeof payload.fixture !== 'object' || typeof payload.score !== 'object') {
    return res.status(400).json({ error: 'CRICKET_WEBHOOK_PAYLOAD_INVALID' });
  }

  const scoreTeams = Array.isArray(payload.score.teams)
    ? payload.score.teams.filter((team: unknown) => String(team ?? '').trim()) : [];
  const suppliedFixtureTeams = Array.isArray(payload.fixture.teams)
    ? payload.fixture.teams.filter((team: unknown) => String(team ?? '').trim()) : [];
  const fixtureTeams = suppliedFixtureTeams.length >= 2 ? suppliedFixtureTeams : scoreTeams;
  const webhookFixture = {
    ...payload.fixture,
    id: payload.fixture.id || payload.fixture.match_id || payload.match_id,
    teams: fixtureTeams,
    title: payload.fixture.title || payload.fixture.name || payload.score.title,
    team_a: payload.fixture.team_a || payload.fixture.teamA || fixtureTeams[0],
    team_b: payload.fixture.team_b || payload.fixture.teamB || fixtureTeams[1],
  };
  const normalizedRow = normalizeBlacff07LiveScore(webhookFixture, { data: payload.score });
  upsertCricketFixtures([webhookFixture]);
  const expectedMatchId = String(payload.match_id || webhookFixture.id || '');
  if (!normalizedRow || String(normalizedRow.external_match_id) !== expectedMatchId) {
    return res.status(422).json({ error: 'CRICKET_WEBHOOK_MATCH_INVALID' });
  }

  console.info('[cricket-webhook] payload validated', { requestId, matchId: normalizedRow.external_match_id });

  try {
    const previousSnapshots = await getCricketLiveScoreSnapshot().catch(() => []);
    const previous = previousSnapshots.find((item: any) =>
      String(item.matchId ?? item.external_match_id ?? '') === String(normalizedRow.external_match_id));
    const row = mergeProviderScorecardDetails(normalizedRow, previous);
    const result = await fanOutCricketLiveScores([row]);
    if (result.failures.length) {
      console.error('[cricket-webhook] score fanout failed', { requestId, matchId: normalizedRow.external_match_id, failures: result.failures });
      return res.status(503).json({ error: 'CRICKET_WEBHOOK_FANOUT_FAILED', failures: result.failures });
    }
    console.info('[cricket-webhook] transient score cache updated', {
      requestId,
      matchId: row.external_match_id,
      playerMatchesUpdated: result.playerMatchesUpdated,
    });
    console.info('[cricket-webhook] score fanout completed', {
      requestId,
      matchId: row.external_match_id,
      uiClientsReached: result.uiClientsReached,
      playerMatchesUpdated: result.playerMatchesUpdated,
    });
    return res.status(202).json({
      accepted: true,
      requestId,
      matchId: row.external_match_id,
      uiClientsReached: result.uiClientsReached,
      playerMatchesUpdated: result.playerMatchesUpdated,
    });
  } catch (error) {
    console.error('[cricket-webhook] processing failed', { requestId, matchId: normalizedRow.external_match_id, error: error instanceof Error ? error.message : String(error) });
    return res.status(503).json({ error: 'CRICKET_WEBHOOK_PROCESSING_FAILED' });
  }
});

// Provider ingestion is OFF unless explicitly enabled. Provider scores are cached for read-only score display
// and are the only permitted probability source for the existing automatic odds engine. They never settle bets.
blacff07CricketRouter.get('/status', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), (_req, res) => {
  const config = getBlacff07Config();
  return res.json({
    provider: 'blacff07/cricket-api',
    enabled: config.enabled,
    configured: Boolean(config.baseUrl),
    mode: 'PROVIDER_SCORE_DISPLAY_AND_NATIVE_PROBABILITY_ODDS',
    persistence: config.enabled ? 'PROVIDER_LIVE_SCORE_CACHE' : 'DISABLED',
    playerDisplay: config.enabled ? 'READ_ONLY' : 'DISABLED',
    productionBettingUse: 'PROVIDER_WIN_PROBABILITY_ONLY',
    webhookConfigured: Boolean(String(process.env.CRICKET_BLACFF07_WEBHOOK_SECRET || '').trim()),
    sourceNotice: 'Unofficial Cricbuzz-scraping project; confirm source permissions and terms before use.',
  });
});

blacff07CricketRouter.post('/sync-fixtures', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (_req, res) => {
  try {
    const result = await syncBlacff07Fixtures();
    return res.json({ provider: 'blacff07/cricket-api', ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'CRICKET_FIXTURE_SYNC_FAILED';
    const disabled = message === 'CRICKET_BLACFF07_PROVIDER_DISABLED';
    return res.status(disabled ? 503 : 502).json({ error: message });
  }
});

blacff07CricketRouter.get('/upcoming-matches', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req, res) => {
  try {
    const page = Math.min(20, Math.max(1, Number(req.query.page) || 1));
    const data = await requestBlacff07('upcoming-matches', undefined, { query: { page: String(page), per_page: '50' } });
    return res.json({ provider: 'blacff07/cricket-api', experimental: true, data });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'CRICKET_PROVIDER_REQUEST_FAILED';
    const disabled = message === 'CRICKET_BLACFF07_PROVIDER_DISABLED';
    return res.status(disabled ? 503 : 502).json({ error: message });
  }
});

blacff07CricketRouter.post('/sync-live-scores', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (_req, res) => {
  try {
    const result = await syncBlacff07LiveScores();
    return res.json({ provider: 'blacff07/cricket-api', ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'CRICKET_LIVE_SCORE_SYNC_FAILED';
    const disabled = message === 'CRICKET_BLACFF07_PROVIDER_DISABLED';
    return res.status(disabled ? 503 : 502).json({ error: message });
  }
});

blacff07CricketRouter.get('/live-matches', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (_req: AuthenticatedRequest, res) => {
  try {
    const data = await requestBlacff07('live-matches');
    return res.json({ provider: 'blacff07/cricket-api', experimental: true, data });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'CRICKET_PROVIDER_REQUEST_FAILED';
    const disabled = message === 'CRICKET_BLACFF07_PROVIDER_DISABLED';
    return res.status(disabled ? 503 : 502).json({ error: message });
  }
});

async function sendCachedMatchScore(matchId: string, res: import('express').Response, kind: 'live' | 'score') {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(matchId)) {
    return res.status(400).json({ error: 'CRICKET_PROVIDER_INVALID_MATCH_ID' });
  }
  try {
    const snapshots = await getCricketLiveScoreSnapshot();
    const snapshot = snapshots.find((item: any) => String(item.matchId ?? item.external_match_id ?? '') === matchId);
    if (!snapshot) return res.status(404).json({ error: 'CRICKET_PROVIDER_SCORE_NOT_CACHED', matchId });
    const response = kind === 'live'
      ? buildCachedLiveScoreResponse(snapshot)
      : buildCachedFullScorecardResponse(snapshot);
    return res.json({ provider: 'blacff07/cricket-api', experimental: false, ...response });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'CRICKET_PROVIDER_SCORE_CACHE_UNAVAILABLE';
    return res.status(503).json({ error: message });
  }
}

// Admin scorecard reads the shared Redis/memory/DB snapshot. It must not make
// an additional provider GET on every UI refresh; the background synchronizer
// owns provider polling and updates this cache.
blacff07CricketRouter.get('/matches/:matchId/live', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req: AuthenticatedRequest, res) => {
  return sendCachedMatchScore(String(req.params.matchId), res, 'live');
});

blacff07CricketRouter.get('/matches/:matchId/score', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req: AuthenticatedRequest, res) => {
  return sendCachedMatchScore(String(req.params.matchId), res, 'score');
});

// Keep the legacy score/live URL available for older clients during migration.
blacff07CricketRouter.get('/matches/:matchId/score/live', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req: AuthenticatedRequest, res) => {
  try {
    const data = await requestBlacff07('score/live', String(req.params.matchId));
    return res.json({ provider: 'blacff07/cricket-api', experimental: true, data });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'CRICKET_PROVIDER_REQUEST_FAILED';
    const disabled = message === 'CRICKET_BLACFF07_PROVIDER_DISABLED';
    const invalid = message === 'CRICKET_PROVIDER_INVALID_MATCH_ID';
    return res.status(disabled ? 503 : invalid ? 400 : 502).json({ error: message });
  }
});