import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { authenticateJWT, requireRole, AuthenticatedRequest } from '../middleware/auth.middleware';
import { UserRole } from '../../../shared/src/types';
import { fanOutCricketLiveScores, normalizeBlacff07LiveScore } from './blacff07-live-score-sync';
import { getCricketLiveScoreSnapshot } from './cricket-live-score-cache';
import { buildCachedFullScorecardResponse, buildCachedLiveScoreResponse } from './blacff07-scorecard-view';
import { getCricketFixtures, upsertCricketFixtures } from '../sports/sports-push-cache';
import { broadcastCricketFixtures } from '../services/realtime-ws.service';
import { processCricketProviderPush } from './cricket.routes';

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
  let envelope: any;
  try {
    envelope = JSON.parse(decoded.toString('utf8'));
  } catch {
    return res.status(400).json({ error: 'CRICKET_WEBHOOK_PAYLOAD_INVALID' });
  }
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    return res.status(400).json({ error: 'CRICKET_WEBHOOK_PAYLOAD_INVALID' });
  }
  const payload: any = envelope.payload && typeof envelope.payload === 'object' && !Array.isArray(envelope.payload)
    ? envelope.payload
    : envelope.data && typeof envelope.data === 'object' && !Array.isArray(envelope.data)
      ? envelope.data : envelope;
  const eventType = String(envelope.event_type || envelope.eventType || envelope.type || payload.event_type || payload.type || '').toLowerCase();

  // Fixture publication is transient and push-only. It never writes fixtures
  // or canonical match rows to Supabase.
  if (Array.isArray(payload.fixtures)) {
    const accepted = upsertCricketFixtures(payload.fixtures);
    if (payload.fixtures.length && accepted === 0) {
      return res.status(422).json({ error: 'CRICKET_WEBHOOK_FIXTURES_INVALID' });
    }
    const uiClientsReached = broadcastCricketFixtures(getCricketFixtures());
    return res.status(202).json({ accepted: true, fixturesAccepted: accepted, uiClientsReached, requestId });
  }
  const fixtureInput = payload.fixture || payload.match || (eventType === 'fixture' ? payload : null);
  const scoreInput = payload.score || payload.scorecard || payload.live_score || null;
  const fixtureOnlyEvent = eventType === 'fixture' || !scoreInput
    || (typeof scoreInput === 'object' && !Array.isArray(scoreInput) && Object.keys(scoreInput).length === 0);
  if (fixtureInput && typeof fixtureInput === 'object' && fixtureOnlyEvent) {
    const accepted = upsertCricketFixtures([fixtureInput]);
    if (!accepted) return res.status(422).json({ error: 'CRICKET_WEBHOOK_FIXTURE_INVALID' });
    const uiClientsReached = broadcastCricketFixtures(getCricketFixtures());
    return res.status(202).json({ accepted: true, fixturesAccepted: accepted, uiClientsReached, requestId });
  }
  if (!fixtureInput || !scoreInput || typeof fixtureInput !== 'object' || typeof scoreInput !== 'object') {
    return res.status(400).json({ error: 'CRICKET_WEBHOOK_PAYLOAD_INVALID' });
  }

  const scoreTeams = Array.isArray(scoreInput.teams)
    ? scoreInput.teams.filter((team: unknown) => String(team ?? '').trim()) : [];
  const suppliedFixtureTeams = Array.isArray(fixtureInput.teams)
    ? fixtureInput.teams.filter((team: unknown) => String(team ?? '').trim()) : [];
  const fixtureTeams = suppliedFixtureTeams.length >= 2 ? suppliedFixtureTeams : scoreTeams;
  const webhookFixture = {
    ...fixtureInput,
    id: fixtureInput.id || fixtureInput.match_id || payload.match_id || envelope.match_id,
    teams: fixtureTeams,
    title: fixtureInput.title || fixtureInput.name || scoreInput.title,
    team_a: fixtureInput.team_a || fixtureInput.teamA || fixtureTeams[0],
    team_b: fixtureInput.team_b || fixtureInput.teamB || fixtureTeams[1],
  };
  const scoreWithOrdering = { ...scoreInput };
  for (const key of ['event_sequence', 'sequence', 'revision', 'version', 'source_updated_at', 'updated_at', 'last_updated', 'captured_at', 'timestamp']) {
    if (scoreWithOrdering[key] === undefined || scoreWithOrdering[key] === null) {
      scoreWithOrdering[key] = payload[key] ?? envelope[key];
    }
  }
  const normalizedRow = normalizeBlacff07LiveScore(webhookFixture, { data: scoreWithOrdering });
  const expectedMatchId = String(payload.match_id || envelope.match_id || webhookFixture.id || '');
  if (!normalizedRow || String(normalizedRow.external_match_id) !== expectedMatchId) {
    return res.status(422).json({ error: 'CRICKET_WEBHOOK_MATCH_INVALID' });
  }

  console.info('[cricket-webhook] payload validated', { requestId, matchId: normalizedRow.external_match_id });

  try {
    const result = await fanOutCricketLiveScores([normalizedRow]);
    if (result.staleIgnored) {
      console.info('[cricket-webhook] stale provider score ignored', {
        requestId, matchId: normalizedRow.external_match_id,
      });
      return res.status(202).json({
        accepted: true, stale: true, ignored: true,
        requestId, matchId: normalizedRow.external_match_id,
      });
    }
    const row = normalizedRow;
    if (result.failures.length) {
      console.error('[cricket-webhook] score fanout failed', { requestId, matchId: normalizedRow.external_match_id, failures: result.failures });
      return res.status(503).json({ error: 'CRICKET_WEBHOOK_FANOUT_FAILED', failures: result.failures });
    }
    upsertCricketFixtures([webhookFixture]);
    broadcastCricketFixtures(getCricketFixtures());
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
    try {
      await processCricketProviderPush(String(row.external_match_id));
    } catch (error) {
      console.warn('[cricket-webhook] automatic odds refresh skipped', {
        requestId, matchId: row.external_match_id,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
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

// Provider ingestion is signed-webhook push-only. Scores and generated odds stay transient;
// final result pushes may be used by the separate settlement workflow.
blacff07CricketRouter.get('/status', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), (_req, res) => {
  const webhookConfigured = Boolean(String(process.env.CRICKET_BLACFF07_WEBHOOK_SECRET || '').trim());
  return res.json({
    provider: 'blacff07/cricket-api',
    enabled: webhookConfigured,
    configured: webhookConfigured,
    mode: 'SIGNED_WEBHOOK_PUSH_ONLY',
    persistence: webhookConfigured ? 'TRANSIENT_MEMORY_OR_REDIS_CACHE' : 'DISABLED',
    playerDisplay: webhookConfigured ? 'READ_ONLY' : 'DISABLED',
    productionBettingUse: 'PROVIDER_WIN_PROBABILITY_ONLY',
    webhookConfigured,
    sourceNotice: 'Unofficial Cricbuzz-scraping project; confirm source permissions and terms before use.',
  });
});

blacff07CricketRouter.post('/sync-fixtures', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), (_req, res) => {
  return res.status(410).json({ error: 'CRICKET_PROVIDER_PULL_DISABLED', mode: 'WEBHOOK_PUSH_ONLY' });
});

blacff07CricketRouter.get('/upcoming-matches', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), (_req, res) => {
  return res.status(410).json({ error: 'CRICKET_PROVIDER_PULL_DISABLED', mode: 'WEBHOOK_PUSH_ONLY' });
});

blacff07CricketRouter.post('/sync-live-scores', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), (_req, res) => {
  return res.status(410).json({ error: 'CRICKET_PROVIDER_PULL_DISABLED', mode: 'WEBHOOK_PUSH_ONLY' });
});

blacff07CricketRouter.get('/live-matches', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), (_req, res) => {
  return res.status(410).json({ error: 'CRICKET_PROVIDER_PULL_DISABLED', mode: 'WEBHOOK_PUSH_ONLY' });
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

// Admin scorecard reads the transient Redis/memory snapshot populated only by
// signed provider pushes. This route never contacts the provider or Supabase.
blacff07CricketRouter.get('/matches/:matchId/live', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req: AuthenticatedRequest, res) => {
  return sendCachedMatchScore(String(req.params.matchId), res, 'live');
});

blacff07CricketRouter.get('/matches/:matchId/score', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req: AuthenticatedRequest, res) => {
  return sendCachedMatchScore(String(req.params.matchId), res, 'score');
});

// Keep the legacy score/live URL available for older clients during migration.
blacff07CricketRouter.get('/matches/:matchId/score/live', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req: AuthenticatedRequest, res) => {
  return sendCachedMatchScore(String(req.params.matchId), res, 'live');
});