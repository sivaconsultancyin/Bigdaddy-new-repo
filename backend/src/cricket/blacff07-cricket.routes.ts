import { Router } from 'express';
import { authenticateJWT, requireRole, AuthenticatedRequest } from '../middleware/auth.middleware';
import { UserRole } from '../../../shared/src/types';
import { getBlacff07Config, requestBlacff07 } from './blacff07-cricket-provider';
import { syncBlacff07Fixtures } from './blacff07-fixture-sync';
import { syncBlacff07LiveScores } from './blacff07-live-score-sync';

export const blacff07CricketRouter = Router();

// Provider ingestion is OFF unless explicitly enabled. Provider scores are cached for read-only player display;
// they must never be used for admin scoring, betting, odds, or settlement.
blacff07CricketRouter.get('/status', authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), (_req, res) => {
  const config = getBlacff07Config();
  return res.json({
    provider: 'blacff07/cricket-api',
    enabled: config.enabled,
    configured: Boolean(config.baseUrl),
    mode: 'READ_ONLY_SCORE_DISPLAY',
    persistence: config.enabled ? 'PROVIDER_LIVE_SCORE_CACHE' : 'DISABLED',
    playerDisplay: config.enabled ? 'READ_ONLY' : 'DISABLED',
    productionBettingUse: 'DISABLED',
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

for (const [path, endpoint] of [['/matches/:matchId/score', 'score'], ['/matches/:matchId/score/live', 'score/live']] as const) {
  blacff07CricketRouter.get(path, authenticateJWT, requireRole(UserRole.OWNER, UserRole.CRICKET_ADMIN), async (req: AuthenticatedRequest, res) => {
    try {
      const data = await requestBlacff07(endpoint, String(req.params.matchId));
      return res.json({ provider: 'blacff07/cricket-api', experimental: true, data });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'CRICKET_PROVIDER_REQUEST_FAILED';
      const disabled = message === 'CRICKET_BLACFF07_PROVIDER_DISABLED';
      const invalid = message === 'CRICKET_PROVIDER_INVALID_MATCH_ID';
      return res.status(disabled ? 503 : invalid ? 400 : 502).json({ error: message });
    }
  });
}
