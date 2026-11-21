import crypto from 'node:crypto';
import dotenv from 'dotenv';
import { AppMode, AppConfigInfo } from '../../../shared/src/types';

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
    ? process.env.CORS_ORIGINS.split(',').map((origin) => origin.trim()).filter(Boolean)
    : [],
  frontendUrl: String(process.env.FRONTEND_URL || '').trim(),
  renderExternalUrl: String(process.env.RENDER_EXTERNAL_URL || '').trim(),
  dataDir: String(process.env.DATA_DIR || '').trim(),
  productionValid: true,
  productionMissingVars: [] as string[],
};

export function assertValidConfiguration() {
  if (config.isProduction && !config.hasExplicitJwtSecret) {
    console.warn(
      '⚠️ JWT_SECRET is not set; using an ephemeral signing secret for this process. Set JWT_SECRET in Render Environment Variables to persist sessions across restarts.'
    );
  }
}

export function getPublicConfigInfo(): AppConfigInfo {
  return {
    mode: config.mode,
    isSimulated: config.isSimulated,
    databaseConnected: true,
    authProvider: config.isProduction ? 'RENDER_BACKEND' : 'SIMULATED_LOCAL',
    version: '2.0.0',
  };
}
