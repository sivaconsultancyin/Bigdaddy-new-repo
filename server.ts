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
import { gameRouter } from './backend/src/routes/game.routes';
import { auditRouter } from './backend/src/routes/audit.routes';
import { healthMonitorRouter } from './backend/src/routes/health-monitor.routes';
import { mountBackendGameModules, getBackendGameRouters } from './backend/src/games';
import { recordHealthFailure } from './backend/src/services/health-monitor.service';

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

function isAllowedCorsOrigin(origin: string, req: express.Request): boolean {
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
  const host = req.get('host');
  if (host && (origin === `https://${host}` || origin === `http://${host}`)) {
    return true;
  }

  // In development/preview, allow preview iframe origins when CORS_ORIGINS is not pinned
  if (!config.isProduction && config.corsOrigins.length === 0) {
    return true;
  }

  return false;
}

async function startServer() {
  assertValidConfiguration();

  const routers = [
    authRouter,
    walletRouter,
    tokenRequestRouter,
    gameRouter,
    auditRouter,
    healthMonitorRouter,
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
      const expectedValidationProbe = ['/auth/login', '/auth/register-referral', '/auth/create-user'].includes(pathName) && [400, 422].includes(statusCode);
      const healthPanelProbe = pathName === '/monitoring/failures';
      const shouldRecord = !healthPanelProbe && !expectedValidationProbe &&
        (statusCode >= 500 || durationMs >= 5000 || (statusCode === 401 && pathName === '/auth/login') || (statusCode >= 400 && statusCode < 500 && ![401, 403].includes(statusCode)));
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
  const serveProductionStatic = process.env.NODE_ENV === 'production' && !process.env.DEV_MODE;
  const distReady = !serveProductionStatic || fs.existsSync(distIndexPath);

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'BigDaddy Casino Render Game Engine Server',
      mode: config.mode,
      databaseConnected: true,
      businessDataPersistence: config.dataDir ? 'DISK_SNAPSHOT_LEDGER' : 'BACKEND_LEDGER',
      productionFinancialApisEnabled: true,
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/ready', (_req, res) => {
    if (!distReady) {
      return res.status(503).json({
        ready: false,
        reason: 'MISSING_PRODUCTION_BUILD_DIST',
        databaseConnected: true,
        timestamp: new Date().toISOString(),
      });
    }
    return res.json({
      ready: true,
      reason: null,
      databaseConnected: true,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/config', (_req, res) => {
    res.json(getPublicConfigInfo());
  });

  const authRateLimiter = createAuthRateLimiter(40, 60_000);
  app.use('/api/auth/login', authRateLimiter);
  app.use('/api/auth/register-referral', authRateLimiter);

  app.use('/api/monitoring', healthMonitorRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/wallet', walletRouter);
  app.use('/api/requests', tokenRequestRouter);
  mountBackendGameModules(app);
  app.use('/api/games', gameRouter);
  app.use('/api/audit', auditRouter);

  // Unknown /api routes must return JSON 404 rather than SPA index.html
  app.use('/api', (_req, res) => {
    return res.status(404).json({ error: 'API_ROUTE_NOT_FOUND', message: 'Requested API endpoint does not exist.' });
  });

  app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) return next(error);
    const detail = error instanceof Error ? error.message : String(error);
    res.locals.healthReasonCode = 'UNHANDLED_API_EXCEPTION';
    res.locals.healthReason = 'Unhandled backend exception.';
    console.error('Unhandled API request failure:', detail);
    return res.status(500).json({ error: 'REQUEST_FAILED', message: 'Internal server error. Please retry.' });
  });

  const server = http.createServer(app);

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
    db.flushToDisk();
    server.close(() => {
      process.exit(0);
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
