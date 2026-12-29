export type ProviderScoreStatusRow = {
  status?: string | null;
  runs?: number | string | null;
  wickets?: number | string | null;
  legal_balls?: number | string | null;
  score_text?: string | null;
  overs?: string | null;
  last_synced_at?: string | null;
};

export type ProviderMatchStatus = 'LIVE' | 'COMPLETED' | 'CANCELLED' | 'SCHEDULED' | 'UNKNOWN';

const ACTIVE_STATUSES = new Set(['LIVE', 'IN_PROGRESS', 'INNINGS_BREAK', 'TOSS', 'TOSS_DONE', 'TOSS_RESULT']);
const TERMINAL_STATUSES = new Set(['COMPLETED', 'COMPLETE', 'FINISHED', 'RESULT', 'RESULTS', 'CANCELLED', 'CANCELED', 'ABANDONED', 'NO_RESULT', 'WASHED_OUT']);
const SCHEDULED_STATUSES = new Set(['UPCOMING', 'UPCOMING_MATCH', 'PREVIEW', 'SCHEDULED', 'NOT_STARTED', 'FIXTURE', 'TO_BE_PLAYED', 'YET_TO_START']);

export function normalizeProviderMatchStatus(value: unknown): ProviderMatchStatus {
  const status = String(value || '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
  if (!status) return 'UNKNOWN';
  // Toss-result labels describe the toss, not the match winner or match completion.
  if (['TOSS', 'TOSS_DONE', 'TOSS_RESULT'].includes(status)) return 'LIVE';
  // Cricbuzz-style result strings are often returned in the status field,
  // e.g. "Karnataka won by 6 wkts" rather than the literal "Complete".
  if (/(?:^|_)WON_BY(?:_|$)/.test(status) || /(?:^|_)MATCH_(?:TIED|DRAWN)(?:_|$)/.test(status)) return 'COMPLETED';
  if (TERMINAL_STATUSES.has(status) || /(?:^|_)(?:COMPLETED|COMPLETE|FINISHED|RESULT|CANCELLED|CANCELED|ABANDONED|NO_RESULT|WASHED_OUT)(?:_|$)/.test(status)) {
    return /CANCEL|ABANDON|NO_RESULT|WASHED_OUT/.test(status) ? 'CANCELLED'
      : /COMPLETED|COMPLETE|FINISHED|RESULT/.test(status) ? 'COMPLETED' : 'UNKNOWN';
  }
  if (ACTIVE_STATUSES.has(status) || /(?:^|_)(?:LIVE|IN_PROGRESS|INNINGS_BREAK|STUMPS|TEA|LUNCH|TOSS|TOSS_DONE|TOSS_RESULT)(?:_|$)/.test(status)) return 'LIVE';
  if (SCHEDULED_STATUSES.has(status) || /(?:^|_)(?:UPCOMING|PREVIEW|SCHEDULED|NOT_STARTED|FIXTURE|YET_TO_START|TO_BE_PLAYED)(?:_|$)/.test(status)) return 'SCHEDULED';
  return 'UNKNOWN';
}

export function isProviderScoreLive(
  row: ProviderScoreStatusRow,
  now = Date.now(),
  freshnessMs = 3 * 60 * 1000,
): boolean {
  const status = normalizeProviderMatchStatus(row.status);
  if (status !== 'LIVE' && status !== 'UNKNOWN') return false;

  const syncedAt = row.last_synced_at ? Date.parse(row.last_synced_at) : Number.NaN;
  const age = now - syncedAt;
  // Explicit LIVE labels are not sufficient: a provider row can remain LIVE
  // after the match ends or disappears from the feed. Match the cache's
  // three-minute freshness window before publishing or pricing it.
  if (!Number.isFinite(syncedAt) || age < -2 * 60 * 1000 || age > freshnessMs) return false;
  if (status === 'LIVE') return true;

  const hasNumericScore = [row.runs, row.wickets, row.legal_balls]
    .some(value => value !== null && value !== undefined && Number.isFinite(Number(value)) && Number(value) > 0);
  const hasScoreText = /\b\d+\s*\/\s*\d+\b/.test(String(row.score_text || ''));
  const hasOvers = /\b\d+\.\d+\b/.test(String(row.overs || ''));
  return hasNumericScore || hasScoreText || hasOvers;
}


/** Resolve the canonical player status without trusting a missing or stale Provider snapshot. */
export function effectivePlayerCricketStatus(
  canonicalStatus: unknown,
  providerStatus: unknown,
  hasProviderSnapshot: boolean,
): string {
  const canonical = String(canonicalStatus || '').toUpperCase();
  const provider = String(providerStatus || '').toUpperCase();
  const terminal = new Set(['COMPLETED','FINISHED','RESULT','NO_RESULT','ABANDONED','CANCELLED','CANCELED']);
  if (terminal.has(canonical)) return canonical;
  if (['LIVE','INNINGS_BREAK'].includes(canonical)
    && (!hasProviderSnapshot || !provider || ['UNKNOWN','SCHEDULED','UPCOMING'].includes(provider))) return 'UNKNOWN';
  if (['LIVE','IN_PROGRESS'].includes(provider)) return 'LIVE';
  if (provider === 'INNINGS_BREAK') return 'INNINGS_BREAK';
  if (['COMPLETED','COMPLETE','FINISHED','RESULT','NO_RESULT'].includes(provider)) return 'COMPLETED';
  if (['ABANDONED','CANCELLED','CANCELED'].includes(provider)) return 'ABANDONED';
  return canonical || 'UNKNOWN';
}

/** Terminal match states must never be moved back to LIVE by an older provider poll. */
export function isTerminalProviderMatchStatus(value: unknown): boolean {
  const status = normalizeProviderMatchStatus(value);
  return status === 'COMPLETED' || status === 'CANCELLED';
}

/** Preserve the stored terminal status when a stale provider response is non-terminal. */
export function preserveTerminalProviderMatchStatus(existingStatus: unknown, incomingStatus: unknown): string {
  if (isTerminalProviderMatchStatus(existingStatus) && !isTerminalProviderMatchStatus(incomingStatus)) {
    return String(existingStatus).trim().toUpperCase();
  }
  return String(incomingStatus ?? existingStatus ?? 'UNKNOWN').trim().toUpperCase();
}


/** Ignore a stale non-terminal provider poll after a match has reached a terminal state. */
export function shouldIgnoreStaleProviderMatchUpdate(existingStatus: unknown, incomingStatus: unknown): boolean {
  return isTerminalProviderMatchStatus(existingStatus) && !isTerminalProviderMatchStatus(incomingStatus);
}


/** A stale LIVE label must not keep a limited-overs match active after both innings are complete. */
export function isCompletedByProviderInnings(
  inningsScores: unknown,
  currentInnings?: unknown,
  format?: unknown,
  result?: unknown,
): boolean {
  if (typeof result === 'string' && result.trim()) return true;
  const matchFormat = String(format ?? '').toUpperCase().replace(/[\s-]+/g, '_');
  if (/TEST|FIRST_CLASS|FOUR_DAY|MULTI_DAY/.test(matchFormat)) return false;
  if (!Array.isArray(inningsScores) || inningsScores.length < 2) return false;
  const complete = inningsScores.every((innings: any) => innings && typeof innings === 'object'
    && (innings.completed === true || innings.is_completed === true || innings.isCompleted === true));
  if (!complete) return false;
  const current = Number(currentInnings);
  return !Number.isFinite(current) || current <= inningsScores.length;
}


export type CricketExchangeMarketConfig = {
  enabled: boolean;
  status: 'SUSPENDED' | 'OPEN' | 'IN_PLAY';
  liveScoreFresh: boolean;
};

/** Keep in-play exchange markets enabled only while the backend score cache is fresh. */
export function resolveCricketExchangeMarketConfig(
  bettingOpen: boolean,
  matchStatus: unknown,
  scoreUpdatedAt: unknown,
  now = Date.now(),
  freshnessMs = 20_000,
): CricketExchangeMarketConfig {
  const status = String(matchStatus || 'SCHEDULED').toUpperCase();
  const isLive = status === 'LIVE' || status === 'INNINGS_BREAK';
  const scoreAt = Date.parse(String(scoreUpdatedAt || ''));
  const age = now - scoreAt;
  const liveScoreFresh = Number.isFinite(scoreAt) && age >= -2 * 60 * 1000 && age <= freshnessMs;
  const enabled = bettingOpen
    && ['SCHEDULED', 'LIVE', 'INNINGS_BREAK'].includes(status)
    && (!isLive || liveScoreFresh);
  return {
    enabled,
    status: !enabled ? 'SUSPENDED' : isLive ? 'IN_PLAY' : 'OPEN',
    liveScoreFresh,
  };
}
