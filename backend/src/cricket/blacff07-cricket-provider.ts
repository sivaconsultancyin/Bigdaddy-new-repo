export type Blacff07Endpoint = 'live-matches' | 'upcoming-matches' | 'score' | 'score/live' | 'match/live' | 'match/score' | 'match/result';

export interface Blacff07Config {
  enabled: boolean;
  baseUrl: string;
}

export function getBlacff07Config(env: NodeJS.ProcessEnv = process.env): Blacff07Config {
  // Canonical names describe the deployed BigDaddy Cricbuzz scraper. Keep the
  // legacy BLACFF07 keys as fallbacks so existing Render deployments keep working.
  const rawBase = String(env.CRICKET_API_BASE_URL || env.CRICKET_BLACFF07_API_BASE_URL || '').trim();
  const enabledValue = env.CRICKET_API_PROVIDER_ENABLED ?? env.CRICKET_BLACFF07_PROVIDER_ENABLED;
  const enabled = String(enabledValue || '').toLowerCase() === 'true';
  if (!rawBase) return { enabled: false, baseUrl: '' };
  let parsed: URL;
  try { parsed = new URL(rawBase); } catch { return { enabled: false, baseUrl: '' }; }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname))) {
    return { enabled: false, baseUrl: '' };
  }
  return { enabled, baseUrl: parsed.toString().replace(/\/+$/, '') };
}

/**
 * Provider pull access is intentionally disabled. Cricket data must arrive
 * through the signed provider webhook; this guard prevents accidental GET
 * requests if a legacy synchronizer is called by mistake.
 */
export async function requestBlacff07(
  _endpoint: Blacff07Endpoint,
  _matchId?: string,
  _options: { config?: Blacff07Config; fetchImpl?: typeof fetch; query?: Record<string, string>; retryAttempts?: number; retryBaseDelayMs?: number } = {},
): Promise<unknown> {
  throw new Error('CRICKET_PROVIDER_PULL_DISABLED');
}
