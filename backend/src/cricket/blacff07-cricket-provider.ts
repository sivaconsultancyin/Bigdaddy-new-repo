/** @deprecated Outbound Cricket API requests are disabled. Data arrives only by signed webhook. */
export type Blacff07Endpoint = 'live-matches' | 'upcoming-matches' | 'score' | 'score/live' | 'match/live' | 'match/score' | 'match/result';

export interface Blacff07Config {
  enabled: boolean;
  baseUrl: string;
}

export function getBlacff07Config(_env: NodeJS.ProcessEnv = process.env): Blacff07Config {
  return { enabled: false, baseUrl: '' };
}

export async function requestBlacff07(
  _endpoint: Blacff07Endpoint,
  _matchId?: string,
  _options: { config?: Blacff07Config; fetchImpl?: typeof fetch; query?: Record<string, string>; retryAttempts?: number; retryBaseDelayMs?: number } = {},
): Promise<never> {
  throw new Error('CRICKET_PROVIDER_PULL_DISABLED');
}
