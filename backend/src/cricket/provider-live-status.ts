export type ProviderScoreStatusRow = {
  status?: string | null;
  runs?: number | string | null;
  wickets?: number | string | null;
  legal_balls?: number | string | null;
  score_text?: string | null;
  overs?: string | null;
  last_synced_at?: string | null;
};

const ACTIVE_STATUSES = new Set(['LIVE', 'IN_PROGRESS', 'INNINGS_BREAK']);
const TERMINAL_STATUSES = new Set(['COMPLETED', 'CANCELLED', 'ABANDONED', 'NO_RESULT']);

/**
 * Treat explicit provider live states as live. For UNKNOWN states, require
 * both a recent provider sync and score evidence to avoid surfacing stale rows.
 */
export function isProviderScoreLive(
  row: ProviderScoreStatusRow,
  now = Date.now(),
  freshnessMs = 30 * 60 * 1000,
): boolean {
  const status = String(row.status || '').trim().toUpperCase().replace(/[\\s-]+/g, '_');
  if (ACTIVE_STATUSES.has(status)) return true;
  if (TERMINAL_STATUSES.has(status) || status !== 'UNKNOWN') return false;

  const syncedAt = row.last_synced_at ? Date.parse(row.last_synced_at) : Number.NaN;
  const age = now - syncedAt;
  if (!Number.isFinite(syncedAt) || age < -2 * 60 * 1000 || age > freshnessMs) return false;

  const hasNumericScore = [row.runs, row.wickets, row.legal_balls]
    .some(value => value !== null && value !== undefined && Number.isFinite(Number(value)) && Number(value) > 0);
  const hasScoreText = /\\b\\d+\\s*\\/\\s*\\d+\\b/.test(String(row.score_text || ''));
  const hasOvers = /\\b\\d+\\.\\d+\\b/.test(String(row.overs || ''));
  return hasNumericScore || hasScoreText || hasOvers;
}
