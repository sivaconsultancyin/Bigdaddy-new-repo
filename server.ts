import express from 'express';
import fs from 'node:fs';
import http from 'http';
import { randomUUID } from 'node:crypto';
import path from 'path';
import { fileURLToPath } from 'url';
import { assertValidConfiguration, config, getPublicConfigInfo } from './backend/src/config';
import { db } from './backend/src/db/storage';
import { authRouter } from './backend/src/routes/auth.routes';
import { walletRouter } from './backend/src/routes/wallet.routes';
import { tokenRequestRouter } from './backend/src/routes/tokenRequest.routes';
import { withdrawalRouter } from './backend/src/routes/withdrawal.routes';
import { gameRouter } from './backend/src/routes/game.routes';
import { auditRouter } from './backend/src/routes/audit.routes';
import { healthMonitorRouter } from './backend/src/routes/health-monitor.routes';
import { mountBackendGameModules, getBackendGameRouters, BACKEND_GAME_MODULES, initializeBackendGameEngines, shutdownBackendGameEngines } from './backend/src/games';
import { recordHealthFailure } from './backend/src/services/health-monitor.service';
import { isExpectedValidationProbe, isLoginPath } from './backend/src/services/request-monitoring';
import { postgresStore } from './backend/src/db/postgres';
import { attachRealtimeWebSocketServer } from './backend/src/services/realtime-ws.service';
import { cricketRouter, syncCricketPlayerWindowFixtures, syncCricketProviderLiveMatches, syncCricketScheduledMatchesNearStart, syncCricketOpenBetProviderResults } from './backend/src/cricket/cricket.routes';
import { exchangeRouter } from './backend/src/exchange/exchange.routes';
import { footballRouter } from './backend/src/football/football.routes';
import { blacff07CricketRouter } from './backend/src/cricket/blacff07-cricket.routes';
import { getBlacff07Config } from './backend/src/cricket/blacff07-cricket-provider';
import { syncBlacff07Fixtures } from './backend/src/cricket/blacff07-fixture-sync';
import { cricketScoreEndpointForCycle, inspectCricketLiveScoreDatabaseSync, syncBlacff07LiveScores } from './backend/src/cricket/blacff07-live-score-sync';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function wrapAsyncRouter(router: any) {
  for (const layer of router.stack ?? []) {
    for (const routeLayer of layer.route?.stack ?? []) {
      const handler = routeLayer.handle;
      if (handler?.constructor?.name !== 'AsyncFunction' || handler.__asyncErrorWrapped) continue;
      const wrapped = (req: express.Request, res: express.Response, next: express.NextFunction) => {
        Promise.resolve(handler(req, res, next)).catch(next);
      };
      (wrapped as any).__asyncErrorWrapped = true;
      routeLayer.handle = wrapped;
    }
  }
}

function createAuthRateLimiter(maxRequests = 40, windowMs = 60_000): express.RequestHandler {
  const hits = new Map<string, { count: number; resetAt: number }>();
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits.entries()) {
      if (entry.resetAt <= now) hits.delete(key);
    }
  }, windowMs);
  if (typeof cleanupTimer.unref === 'function') {
    cleanupTimer.unref();
  }

  return (req, res, next) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const current = hits.get(ip);
    if (!current || current.resetAt <= now) {
      hits.set(ip, { count: 1, resetAt: now + windowMs });
      return next();
    }
    current.count += 1;
    if (current.count > maxRequests) {
      res.setHeader('Retry-After', Math.ceil((current.resetAt - now) / 1000).toString());
      return res.status(429).json({ error: 'TOO_MANY_REQUESTS', message: 'Too many authentication attempts. Please wait a minute.' });
    }
    return next();
  };
}

function isOriginAllowed(origin: string, hostHeader?: string): boolean {
  if (config.corsOrigins.includes('*') || config.corsOrigins.includes(origin)) {
    return true;
  }

  if (config.frontendUrl && origin === config.frontendUrl) {
    return true;
  }

  if (config.renderExternalUrl && origin === config.renderExternalUrl) {
    return true;
  }

  // Allow Capacitor / mobile APK shell origins
  if (
    origin === 'capacitor://localhost' ||
    origin === 'ionic://localhost' ||
    origin === 'https://localhost' ||
    origin === 'http://localhost'
  ) {
    return true;
  }

  // Allow same-host origin behind Render reverse proxy
  if (hostHeader && (origin === `https://${hostHeader}` || origin === `http://${hostHeader}`)) {
    return true;
  }

  // In development/preview, allow preview iframe origins when CORS_ORIGINS is not pinned
  if (!config.isProduction && config.corsOrigins.length === 0) {
    return true;
  }

  return false;
}

function isAllowedCorsOrigin(origin: string, req: express.Request): boolean {
  return isOriginAllowed(origin, req.get('host'));
}

async function startServer() {
  assertValidConfiguration();
  await db.init();
  await initializeBackendGameEngines();
  if (getBlacff07Config().enabled) {
    const sync = () => syncBlacff07Fixtures().then(async (result) => {
      console.log('[cricket-provider] fixture sync complete', result);
      await syncCricketPlayerWindowFixtures();
    }).catch((error) => {
      console.warn('[cricket-provider] fixture/player-window sync skipped:', error instanceof Error ? error.message : String(error));
    });
    void sync();
    let liveScoreSyncRunning = false;
    let scorePollCycle = 0;
    const liveSync = async () => {
      // Keep a single provider poll in flight. Slow upstream responses must not
      // pile up overlapping jobs and make the displayed score even staler.
      if (liveScoreSyncRunning) {
        console.warn('[cricket-provider] live score sync skipped: previous poll still running');
        return;
      }
      liveScoreSyncRunning = true;
      const startedAt = Date.now();
      const endpoint = cricketScoreEndpointForCycle(scorePollCycle);
      try {
        const result = await syncBlacff07LiveScores(endpoint);
        console.log('[cricket-provider] live score sync complete', {
          endpoint,
          ...result,
          durationMs: Date.now() - startedAt,
        });
      } catch (error) {
        console.warn('[cricket-provider] live score sync skipped:', error instanceof Error ? error.message : String(error));
      } finally {
        scorePollCycle += 1;
        liveScoreSyncRunning = false;
      }
    };
    const webhookPushMode = String(process.env.CRICKET_BLACFF07_WEBHOOK_MODE || '').toLowerCase() === 'true';
    if (!webhookPushMode) {
      void liveSync();
    } else {
      console.log('[cricket-provider] signed webhook mode enabled; backend score polling disabled');
    }
    let playerMatchPublishRunning = false;
    const publishPlayerMatches = async () => {
      if (playerMatchPublishRunning) return;
      playerMatchPublishRunning = true;
      try {
        await syncCricketProviderLiveMatches();
      } catch (error) {
        console.warn('[cricket-provider] player match publication skipped:', error instanceof Error ? error.message : String(error));
      } finally {
        playerMatchPublishRunning = false;
      }
    };
    void publishPlayerMatches();
    const fixtureSyncTimer = setInterval(() => void sync(), 5 * 60 * 1000);
    const playerMatchPublishTimer = setInterval(() => void publishPlayerMatches(), 15_000);
    let scheduledStartPollRunning = false;
    const pollScheduledStarts = async () => {
      if (scheduledStartPollRunning) return;
      scheduledStartPollRunning = true;
      try {
        const result = await syncCricketScheduledMatchesNearStart();
        if (result.due || result.failures) console.log('[cricket-provider] scheduled-start match poll', result);
      } catch (error) {
        console.warn('[cricket-provider] scheduled-start polling skipped:', error instanceof Error ? error.message : String(error));
      } finally {
        scheduledStartPollRunning = false;
      }
    };
    void pollScheduledStarts();
    const scheduledStartPollTimer = setInterval(() => void pollScheduledStarts(), 15_000);
    let openBetResultPollRunning = false;
    const pollOpenBetResults = async () => {
      if (openBetResultPollRunning) return;
      openBetResultPollRunning = true;
      try {
        const result = await syncCricketOpenBetProviderResults();
        if (result.openMatches || result.failures) {
          console.log('[cricket-provider] open-bet result poll', result);
        }
      } catch (error) {
        console.warn('[cricket-provider] open-bet result polling skipped:', error instanceof Error ? error.message : String(error));
      } finally {
        openBetResultPollRunning = false;
      }
    };
    void pollOpenBetResults();
    const openBetResultPollTimer = setInterval(() => void pollOpenBetResults(), 60_000);
    // Alternate /matches/:id/live and /matches/:id/score every 3.5 seconds.
    // Keep one cycle in flight; a slow provider response skips a tick rather
    // than overlapping requests or reordering the endpoint sequence.
    const liveScoreSyncTimer = webhookPushMode ? null : setInterval(() => void liveSync(), 3_500);
    let databaseReconcileRunning = false;
    const reconcileLiveScoreDatabase = async () => {
      if (databaseReconcileRunning) return;
      databaseReconcileRunning = true;
      try {
        const result = await inspectCricketLiveScoreDatabaseSync();
        console.log('[cricket-provider] five-minute DB reconciliation check', result);
        if (result.stale > 0) {
          console.info('[cricket-provider] stale provider score snapshots detected; waiting for the regular live-score poll', {
            stale: result.stale,
            mismatched: result.mismatched,
            missing: result.missing,
            databaseOnly: result.databaseOnly,
          });
        }
        if (result.needsSync) {
          console.warn('[cricket-provider] actionable provider/DB reconciliation drift detected; requesting fresh provider sync', {
            missing: result.missing,
            mismatched: result.mismatched,
            databaseOnly: result.databaseOnly,
          });
          await liveSync();
        }
      } catch (error) {
        console.warn('[cricket-provider] five-minute DB reconciliation failed:', error instanceof Error ? error.message : String(error));
      } finally {
        databaseReconcileRunning = false;
      }
    };
    const databaseReconcileTimer = setInterval(() => void reconcileLiveScoreDatabase(), 5 * 60 * 1000);
    void reconcileLiveScoreDatabase();
    fixtureSyncTimer.unref();
    playerMatchPublishTimer.unref();
    scheduledStartPollTimer.unref();
    openBetResultPollTimer.unref();
    liveScoreSyncTimer?.unref();
    databaseReconcileTimer.unref();
  }

  const routers = [
    authRouter,
    walletRouter,
    tokenRequestRouter,
    withdrawalRouter,
    gameRouter,
    auditRouter,
    healthMonitorRouter,
    cricketRouter,
    exchangeRouter,
    blacff07CricketRouter,
    footballRouter,
    ...getBackendGameRouters(),
  ];
  routers.forEach(wrapAsyncRouter);

  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (config.isProduction && (req.secure || req.headers['x-forwarded-proto'] === 'https')) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  app.use(express.json({ limit: '8mb' }));

  app.use((req, res, next) => {
    const requestId = randomUUID();
    const startedAt = Date.now();
    res.setHeader('X-Request-Id', requestId);
    const originalJson = res.json.bind(res);
    (res as any).json = (body: any) => {
      if (body && typeof body === 'object') {
        if (!res.locals.healthReasonCode) {
          res.locals.healthReasonCode = typeof body.error === 'string' ? body.error : typeof body.code === 'string' ? body.code : '';
        }
        if (!res.locals.healthReason) {
          res.locals.healthReason = typeof body.message === 'string' ? body.message : typeof body.error === 'string' ? body.error : '';
        }
      }
      return originalJson(body);
    };
    res.once('finish', () => {
      const statusCode = res.statusCode;
      const durationMs = Date.now() - startedAt;
      const pathName = req.path;
      const expectedValidationProbe = isExpectedValidationProbe(pathName, statusCode);
      const healthPanelProbe = pathName === '/monitoring/failures';
      const shouldRecord = !healthPanelProbe && !expectedValidationProbe &&
        (statusCode >= 500 || durationMs >= 5000 || (statusCode === 401 && isLoginPath(pathName)) || (statusCode >= 400 && statusCode < 500 && ![401, 403].includes(statusCode)));
      if (shouldRecord) {
        recordHealthFailure({
          requestId,
          method: req.method,
          path: pathName,
          statusCode,
          durationMs,
          reasonCode: res.locals.healthReasonCode || (durationMs >= 5000 ? 'SLOW_REQUEST' : `HTTP_${statusCode}`),
          reason: res.locals.healthReason || (durationMs >= 5000 ? 'Request took longer than 5 seconds.' : `Request completed with HTTP ${statusCode}.`),
        });
      }
    });
    next();
  });

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      if (!isAllowedCorsOrigin(origin, req)) {
        return res.status(403).json({ error: 'ORIGIN_NOT_ALLOWED' });
      }
      res.header('Access-Control-Allow-Origin', origin);
      res.header('Vary', 'Origin');
      if (!config.corsOrigins.includes('*')) {
        res.header('Access-Control-Allow-Credentials', 'true');
      }
    }
    res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization, Idempotency-Key');
    res.header('Access-Control-Max-Age', '600');
    if (req.method === 'OPTIONS') {
      return res.sendStatus(204);
    }
    next();
  });

  const distDir = path.join(__dirname, 'dist');
  const distIndexPath = path.join(distDir, 'index.html');
  const hasDistBundle = fs.existsSync(distIndexPath);
  const serveProductionStatic =
    process.env.NODE_ENV === 'production' &&
    !process.env.DEV_MODE &&
    config.serveStatic &&
    hasDistBundle;
  const distReady = !config.serveStatic || process.env.NODE_ENV !== 'production' || Boolean(process.env.DEV_MODE) || hasDistBundle;

  let realtimeHub: ReturnType<typeof attachRealtimeWebSocketServer> | null = null;

  app.get('/api/health', async (_req, res) => {
    const usingSupabase = postgresStore.isConfigured();
    const transportMode = postgresStore.getTransportMode();
    const isHttps = postgresStore.isHttpsMode();
    const dbOk = usingSupabase ? await postgresStore.checkConnection() : true;
    res.status(dbOk ? 200 : 503).json({
      status: dbOk ? 'ok' : 'degraded',
      service: 'BigDaddy Casino Render Game Engine Server',
      mode: config.mode,
      databaseProvider: transportMode,
      supabaseTransport: isHttps ? 'https' : usingSupabase ? 'postgresql' : 'none',
      supabaseHttpsLinked: isHttps && dbOk,
      databaseConnected: dbOk,
      businessDataPersistence: isHttps
        ? 'SUPABASE_HTTPS'
        : usingSupabase
        ? 'SUPABASE_POSTGRES'
        : config.dataDir
        ? 'DISK_SNAPSHOT_LEDGER'
        : 'IN_MEMORY_LEDGER',
      gamesEngineRunning: true,
      activeGameEngines: BACKEND_GAME_MODULES.map((m) => m.code),
      realtimeWebSocketClients: realtimeHub ? realtimeHub.getConnectedCount() : 0,
      productionFinancialApisEnabled: true,
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/ready', async (_req, res) => {
    const usingSupabase = postgresStore.isConfigured();
    const isHttps = postgresStore.isHttpsMode();
    const dbOk = usingSupabase ? await postgresStore.checkConnection() : true;

    if (!dbOk) {
      const storeErr = postgresStore.getLastError();
      const reason =
        storeErr === 'SUPABASE_SCHEMA_NOT_INITIALIZED'
          ? 'SUPABASE_SCHEMA_NOT_INITIALIZED'
          : isHttps
          ? 'SUPABASE_HTTPS_UNREACHABLE'
          : 'SUPABASE_DATABASE_UNREACHABLE';
      return res.status(503).json({
        ready: false,
        reason,
        databaseProvider: postgresStore.getTransportMode(),
        databaseConnected: false,
        timestamp: new Date().toISOString(),
      });
    }

    if (serveProductionStatic && !distReady) {
      return res.status(503).json({
        ready: false,
        reason: 'MISSING_PRODUCTION_BUILD_DIST',
        databaseProvider: postgresStore.getTransportMode(),
        databaseConnected: dbOk,
        timestamp: new Date().toISOString(),
      });
    }

    return res.json({
      ready: true,
      reason: null,
      databaseProvider: postgresStore.getTransportMode(),
      supabaseHttpsLinked: isHttps && dbOk,
      databaseConnected: dbOk,
      gamesEngineRunning: true,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/config', (_req, res) => {
    res.json(getPublicConfigInfo());
  });

  const authRateLimiter = createAuthRateLimiter(40, 60_000);
  const writeRateLimiter = createAuthRateLimiter(240, 60_000);
  app.use('/api/auth/login', authRateLimiter);
  app.use('/api/auth/register-referral', authRateLimiter);
  app.use('/api', (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      return next();
    }
    return writeRateLimiter(req, res, next);
  });

  app.use('/api/monitoring', healthMonitorRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/wallet', walletRouter);
  app.use('/api/requests', tokenRequestRouter);
  app.use('/api/withdrawals', withdrawalRouter);
  mountBackendGameModules(app);
  app.use('/api/games', gameRouter);
  app.use('/api/audit', auditRouter);
  app.use('/api/cricket', cricketRouter);
  app.use('/api/exchange', exchangeRouter);
  app.use('/api/cricket/providers/blacff07', blacff07CricketRouter);
  app.use('/api/football', footballRouter);

  // Unknown /api routes must return JSON 404 rather than SPA index.html
  app.use('/api', (_req, res) => {
    return res.status(404).json({ error: 'API_ROUTE_NOT_FOUND', message: 'Requested API endpoint does not exist.' });
  });

  app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) return next(error);
    const errObj = error as { type?: string; status?: number; message?: string } | null;
    if (error instanceof SyntaxError && (errObj?.type === 'entity.parse.failed' || errObj?.status === 400)) {
      res.locals.healthReasonCode = 'INVALID_JSON';
      res.locals.healthReason = 'Malformed JSON request body.';
      return res.status(400).json({ error: 'INVALID_JSON', message: 'Invalid JSON request body.' });
    }
    const detail = error instanceof Error ? error.message : String(error);
    res.locals.healthReasonCode = 'UNHANDLED_API_EXCEPTION';
    res.locals.healthReason = 'Unhandled backend exception.';
    console.error('Unhandled API request failure:', detail);
    return res.status(500).json({ error: 'REQUEST_FAILED', message: 'Internal server error. Please retry.' });
  });

  const server = http.createServer(app);
  realtimeHub = attachRealtimeWebSocketServer(server, isOriginAllowed);

  if (serveProductionStatic) {
    if (!distReady) {
      console.error('❌ Production dist/index.html missing. Run `npm run build` before starting in production.');
    }
    app.use('/assets', express.static(path.join(distDir, 'assets'), { maxAge: '7d', immutable: true }));
    app.use(express.static(distDir, { maxAge: '1h', index: false }));
    app.get('*', (_req, res) => {
      if (!fs.existsSync(distIndexPath)) {
        return res.status(503).send('Build artifacts missing. Please run npm run build.');
      }
      res.setHeader('Cache-Control', 'no-cache');
      return res.sendFile(distIndexPath);
    });
  } else if (process.env.NODE_ENV === 'production' && !process.env.DEV_MODE) {
    app.get('/', (_req, res) => {
      return res.json({
        service: 'BigDaddy Casino Render Backend & Game Engines',
        status: 'ok',
        gamesEngineRunning: true,
        activeGameEngines: BACKEND_GAME_MODULES.map((m) => m.code),
        health: '/api/health',
      });
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const shutdown = (signal: string) => {
    console.log(`🛑 Received ${signal}, flushing state and shutting down gracefully...`);
    realtimeHub?.close();
    Promise.resolve(shutdownBackendGameEngines())
      .catch((error) => console.error('Game worker shutdown failed:', error))
      .then(() => db.flushAll())
      .finally(() => {
      server.close(() => {
        process.exit(0);
      });
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));

  const port = config.port;
  server.listen(port, '0.0.0.0', () => {
    console.log(`🎰 BigDaddy Casino game engine server listening on http://0.0.0.0:${port}`);
    console.log(
      `📌 Operational Mode: ${config.mode.toUpperCase()} (Render Express Backend: Game Engines + Auth + Wallet Ledger)`
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start BigDaddy Casino server:', err);
  process.exit(1);
});
