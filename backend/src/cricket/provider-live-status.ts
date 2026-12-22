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

const ACTIVE_STATUSES = new Set(['LIVE', 'IN_PROGRESS', 'INNINGS_BREAK']);
const TERMINAL_STATUSES = new Set(['COMPLETED', 'COMPLETE', 'FINISHED', 'RESULT', 'RESULTS', 'CANCELLED', 'CANCELED', 'ABANDONED', 'NO_RESULT', 'WASHED_OUT']);
const SCHEDULED_STATUSES = new Set(['UPCOMING', 'UPCOMING_MATCH', 'PREVIEW', 'SCHEDULED', 'NOT_STARTED', 'FIXTURE', 'TO_BE_PLAYED', 'YET_TO_START']);

export function normalizeProviderMatchStatus(value: unknown): ProviderMatchStatus {
  const status = String(value || '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
  if (!status) return 'UNKNOWN';
  // Cricbuzz-style result strings are often returned in the status field,
  // e.g. "Karnataka won by 6 wkts" rather than the literal "Complete".
  if (/(?:^|_)WON_BY(?:_|$)/.test(status) || /(?:^|_)MATCH_(?:TIED|DRAWN)(?:_|$)/.test(status)) return 'COMPLETED';
  if (TERMINAL_STATUSES.has(status) || /(?:^|_)(?:COMPLETED|COMPLETE|FINISHED|RESULT|CANCELLED|CANCELED|ABANDONED|NO_RESULT|WASHED_OUT)(?:_|$)/.test(status)) {
    return /CANCEL|ABANDON|NO_RESULT|WASHED_OUT/.test(status) ? 'CANCELLED'
      : /COMPLETED|COMPLETE|FINISHED|RESULT/.test(status) ? 'COMPLETED' : 'UNKNOWN';
  }
  if (ACTIVE_STATUSES.has(status) || /(?:^|_)(?:LIVE|IN_PROGRESS|INNINGS_BREAK|STUMPS|TEA|LUNCH)(?:_|$)/.test(status)) return 'LIVE';
  if (SCHEDULED_STATUSES.has(status) || /(?:^|_)(?:UPCOMING|PREVIEW|SCHEDULED|NOT_STARTED|FIXTURE|YET_TO_START|TO_BE_PLAYED)(?:_|$)/.test(status)) return 'SCHEDULED';
  return 'UNKNOWN';
}

export function isProviderScoreLive(
  row: ProviderScoreStatusRow,
  now = Date.now(),
  freshnessMs = 30 * 60 * 1000,
): boolean {
  const status = normalizeProviderMatchStatus(row.status);
  if (status === 'LIVE') return true;
  if (status !== 'UNKNOWN') return false;

  const syncedAt = row.last_synced_at ? Date.parse(row.last_synced_at) : Number.NaN;
  const age = now - syncedAt;
  if (!Number.isFinite(syncedAt) || age < -2 * 60 * 1000 || age > freshnessMs) return false;

  const hasNumericScore = [row.runs, row.wickets, row.legal_balls]
    .some(value => value !== null && value !== undefined && Number.isFinite(Number(value)) && Number(value) > 0);
  const hasScoreText = /\b\d+\s*\/\s*\d+\b/.test(String(row.score_text || ''));
  const hasOvers = /\b\d+\.\d+\b/.test(String(row.overs || ''));
  return hasNumericScore || hasScoreText || hasOvers;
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
  const matchFormat = String(format ?? '').toUpperCase().replace(/[\\s-]+/g, '_');
  if (/TEST|FIRST_CLASS|FOUR_DAY|MULTI_DAY/.test(matchFormat)) return false;
  if (!Array.isArray(inningsScores) || inningsScores.length < 2) return false;
  const complete = inningsScores.every((innings: any) => innings && typeof innings === 'object'
    && (innings.completed === true || innings.is_completed === true || innings.isCompleted === true));
  if (!complete) return false;
  const current = Number(currentInnings);
  return !Number.isFinite(current) || current <= inningsScores.length;
}
