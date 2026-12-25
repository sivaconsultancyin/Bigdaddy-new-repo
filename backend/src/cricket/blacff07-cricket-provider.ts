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
  return { enabled, baseUrl: parsed.toString().replace(/\\/+$/, '') };
}

export async function requestBlacff07(
  endpoint: Blacff07Endpoint,
  matchId?: string,
  options: { config?: Blacff07Config; fetchImpl?: typeof fetch; query?: Record<string, string>; retryAttempts?: number; retryBaseDelayMs?: number } = {},
): Promise<unknown> {
  const config = options.config || getBlacff07Config();
  if (!config.enabled || !config.baseUrl) throw new Error('CRICKET_BLACFF07_PROVIDER_DISABLED');
  if (['score', 'score/live', 'match/live', 'match/score', 'match/result'].includes(endpoint) && (!matchId || !/^[A-Za-z0-9_-]{1,80}$/.test(matchId))) {
    throw new Error('CRICKET_PROVIDER_INVALID_MATCH_ID');
  }
  const path = endpoint === 'live-matches' ? '/live-matches' : endpoint === 'upcoming-matches' ? '/upcoming-matches' : endpoint === 'match/live' ? `/matches/${encodeURIComponent(matchId!)}/live` : endpoint === 'match/score' ? `/matches/${encodeURIComponent(matchId!)}/score` : endpoint === 'match/result' ? `/matches/${encodeURIComponent(matchId!)}/result` : endpoint === 'score' ? '/score' : '/score/live';
  const url = new URL(path, config.baseUrl);
  // These per-match endpoints encode the match ID in the path, not the query string.
  if (matchId && !['match/live', 'match/score', 'match/result'].includes(endpoint)) url.searchParams.set('id', matchId);
  for (const [key, value] of Object.entries(options.query || {})) url.searchParams.set(key, value);
  const fetchImpl = options.fetchImpl || fetch;
  // Render free instances and the scraper's single-flight cache can briefly return
  // 503 while another fixture page is being refreshed. Retry long enough for that
  // refresh to finish, while keeping the retry budget bounded.
  const retryAttempts = Math.max(1, Math.min(6, Math.floor(options.retryAttempts ?? 5)));
  const retryBaseDelayMs = Math.max(0, options.retryBaseDelayMs ?? 1_000);
  let lastError: unknown;
  for (let attempt = 0; attempt < retryAttempts; attempt++) {
    try {
      const response = await fetchImpl(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(12_000),
      });
      if (!response.ok) {
        const retryable = [429, 502, 503, 504].includes(response.status);
        if (retryable && attempt < retryAttempts - 1) {
          await response.arrayBuffer().catch(() => undefined);
          await new Promise(resolve => setTimeout(resolve, Math.min(retryBaseDelayMs * (2 ** attempt), 8_000)));
          continue;
        }
        throw new Error(`CRICKET_BLACFF07_UPSTREAM_HTTP_${response.status}`);
      }
      const contentType = response.headers.get('content-type') || '';
      if (!contentType.toLowerCase().includes('application/json')) throw new Error('CRICKET_BLACFF07_INVALID_CONTENT_TYPE');
      return response.json();
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      const retryable = message.includes('fetch failed') || message.includes('timed out') || message.includes('aborted');
      if (!retryable || attempt >= retryAttempts - 1) throw error;
      await new Promise(resolve => setTimeout(resolve, Math.min(retryBaseDelayMs * (2 ** attempt), 8_000)));
    }
  }
  throw lastError instanceof Error ? lastError : new Error('CRICKET_BLACFF07_UPSTREAM_UNAVAILABLE');
}
