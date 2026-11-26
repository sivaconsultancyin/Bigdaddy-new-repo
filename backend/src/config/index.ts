import crypto from 'node:crypto';
import dotenv from 'dotenv';
import { AppMode, AppConfigInfo } from '../../../shared/src/types';
import { postgresStore } from '../db/postgres';

dotenv.config();

const isProductionEnv =
  process.env.APP_MODE === 'production' || process.env.NODE_ENV === 'production';

export const appMode: AppMode = isProductionEnv
  ? AppMode.PRODUCTION
  : AppMode.DEVELOPMENT_PREVIEW;

export const isDevelopmentOrPreview = appMode !== AppMode.PRODUCTION;

const envJwtSecret = String(process.env.JWT_SECRET || '').trim();
const envSessionSecret = String(process.env.SESSION_SECRET || '').trim();

const fallbackJwtSecret = crypto.randomBytes(32).toString('hex');
const fallbackSessionSecret = crypto.randomBytes(32).toString('hex');

function normalizeOrigin(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed || trimmed === '*') return trimmed;
  if (!/^https?:\/\//i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return trimmed;
}

export const config = {
  mode: appMode,
  isDevelopmentOrPreview,
  isProduction: appMode === AppMode.PRODUCTION,
  isSimulated: appMode !== AppMode.PRODUCTION,
  port: parseInt(process.env.PORT || '3000', 10),
  jwtSecret: envJwtSecret || fallbackJwtSecret,
  hasExplicitJwtSecret: Boolean(envJwtSecret),
  jwtExpiresIn: '7d',
  sessionSecret: envSessionSecret || fallbackSessionSecret,
  corsOrigins: process.env.CORS_ORIGINS
    ? process.env.CORS_ORIGINS.split(',').map((origin) => normalizeOrigin(origin)).filter(Boolean)
    : [],
  frontendUrl: normalizeOrigin(String(process.env.FRONTEND_URL || '')),
  renderExternalUrl: normalizeOrigin(String(process.env.RENDER_EXTERNAL_URL || '')),
  dataDir: String(process.env.DATA_DIR || '').trim(),
  serveStatic: process.env.SERVE_STATIC !== 'false',
  databaseConfigured: postgresStore.isConfigured(),
  productionValid: true,
  productionMissingVars: [] as string[],
};

export function assertValidConfiguration() {
  if (config.isProduction && (!config.hasExplicitJwtSecret || envJwtSecret.length < 32)) {
    throw new Error(
      'PRODUCTION_CONFIGURATION_ERROR: JWT_SECRET must be explicitly configured with at least 32 characters. Refusing to start with an ephemeral or weak signing secret.'
    );
  }
  if (config.isProduction && !config.databaseConfigured) {
    console.warn(
      '⚠️ Supabase database is not configured; running in ephemeral in-memory mode. Set SUPABASE_URL (https://...) + SUPABASE_SERVICE_ROLE_KEY (or DATABASE_URL) for persistent storage.'
    );
  }
}

export function getPublicConfigInfo(): AppConfigInfo {
  const dbConnected = config.databaseConfigured ? postgresStore.isReady() : true;
  return {
    mode: config.mode,
    isSimulated: config.isSimulated,
    databaseConnected: dbConnected,
    authProvider: config.isProduction ? 'RENDER_BACKEND' : 'SIMULATED_LOCAL',
    version: '2.0.0',
  };
}
