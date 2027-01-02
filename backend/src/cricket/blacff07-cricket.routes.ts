import { Router } from 'express';
import { authenticateJWT, requireRole, AuthenticatedRequest } from '../middleware/auth.middleware';
import { UserRole } from '../../../shared/src/types';
import { getCricketLiveScoreSnapshot } from './cricket-live-score-cache';
import { buildCachedFullScorecardResponse, buildCachedLiveScoreResponse } from './blacff07-scorecard-view';
import { getCricketFixtures, upsertCricketFixtures } from '../sports/sports-push-cache';
import { broadcastCricketFixtures } from '../services/realtime-ws.service';

export const blacff07CricketRouter = Router();

// Provider ingestion is direct HTTPS POST push-only. Scores and generated odds stay transient;
// final result pushes may be used by the separate settlement workflow.
blacff07CricketRouter.get('/status', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), (_req, res) => {
  const directPushConfigured = Boolean(String(process.env.CRICKET_SCORE_PUSH_SECRET || '').trim());
  return res.json({
    provider: 'blacff07/cricket-api',
    enabled: directPushConfigured,
    configured: directPushConfigured,
    mode: 'DIRECT_HTTPS_POST_ONLY',
    persistence: directPushConfigured ? 'TRANSIENT_MEMORY_OR_REDIS_CACHE' : 'DISABLED',
    playerDisplay: directPushConfigured ? 'READ_ONLY' : 'DISABLED',
    productionBettingUse: 'PROVIDER_WIN_PROBABILITY_ONLY',
    directPushConfigured,
    sourceNotice: 'Unofficial Cricbuzz-scraping project; confirm source permissions and terms before use.',
  });
});

blacff07CricketRouter.post('/sync-fixtures', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), (_req, res) => {
  return res.status(410).json({ error: 'CRICKET_PROVIDER_PULL_DISABLED', mode: 'DIRECT_PUSH_ONLY' });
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