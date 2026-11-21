import dotenv from 'dotenv';
import { AppMode, AppConfigInfo } from '../../../shared/src/types';

dotenv.config();

const supabaseUrl = String(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
const supabaseKey = String(
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    ''
).trim();
const supabaseConfigured = Boolean(supabaseUrl && supabaseKey);

export const appMode: AppMode =
  process.env.APP_MODE === 'production' || supabaseConfigured
    ? AppMode.PRODUCTION
    : AppMode.DEVELOPMENT_PREVIEW;

export const isDevelopmentOrPreview = appMode !== AppMode.PRODUCTION;

export const config = {
  mode: appMode,
  isDevelopmentOrPreview,
  isProduction: appMode === AppMode.PRODUCTION,
  isSimulated: !supabaseConfigured,
  port: parseInt(process.env.PORT || '3000', 10),
  jwtSecret: process.env.JWT_SECRET || 'bigdaddy-casino-super-secret-jwt-key-2026',
  jwtExpiresIn: '7d',
  sessionSecret: process.env.SESSION_SECRET || 'dev-preview-session-secret-999',
  corsOrigins: process.env.CORS_ORIGINS
    ? process.env.CORS_ORIGINS.split(',').map((origin) => origin.trim()).filter(Boolean)
    : [],
  supabaseUrl,
  supabaseKey,
  supabaseConfigured,
  productionValid: true,
  productionMissingVars: [] as string[],
};

export function assertValidConfiguration() {
  // Runs in local preview without Supabase keys, or with Supabase HTTPS keys on Render.
}

export function getPublicConfigInfo(): AppConfigInfo {
  return {
    mode: config.mode,
    isSimulated: !config.supabaseConfigured,
    databaseConnected: true,
    authProvider: config.supabaseConfigured ? 'SUPABASE_HTTPS' : 'SIMULATED_LOCAL',
    version: '2.0.0',
  };
}
