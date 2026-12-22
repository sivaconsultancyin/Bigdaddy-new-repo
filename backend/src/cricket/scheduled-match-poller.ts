export type ScheduledFixtureTime = { match_date?: string | null; start_time?: string | null; time_zone?: string | null; };

export function scheduledFixtureStartAt(fixture: ScheduledFixtureTime): number | null {
  const date = String(fixture.match_date || '').trim(), time = String(fixture.start_time || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !time) return null;
  if (time.includes('T')) { const parsed = Date.parse(time); return Number.isFinite(parsed) ? parsed : null; }
  const match = time.match(/^(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return null;
  const hour = Number(match[1]), minute = Number(match[2]), second = Number(match[3] || 0);
  if (hour > 23 || minute > 59 || second > 59 || String(fixture.time_zone || 'Asia/Kolkata') !== 'Asia/Kolkata') return null;
  const parsed = Date.parse(date + 'T' + match[1] + ':' + match[2] + ':' + String(second).padStart(2, '0') + '+05:30');
  return Number.isFinite(parsed) ? parsed : null;
}
export function isScheduledFixtureDueForProviderPoll(fixture: ScheduledFixtureTime, now = Date.now(), beforeStartMs = 10 * 60_000, afterStartMs = 6 * 60 * 60_000): boolean {
  const startsAt = scheduledFixtureStartAt(fixture);
  return startsAt !== null && startsAt >= now - afterStartMs && startsAt <= now + beforeStartMs;
}
export function isScheduledFixtureVisibleDuringStartGrace(fixture: ScheduledFixtureTime, now = Date.now(), graceMs = 6 * 60 * 60_000, upcomingWindowMs = 24 * 60 * 60_000): boolean {
  const startsAt = scheduledFixtureStartAt(fixture);
  return startsAt !== null && startsAt >= now - graceMs && startsAt <= now + upcomingWindowMs;
}
export function hasProviderLiveScoreEvidence(row: { status?: unknown; runs?: unknown; wickets?: unknown; legal_balls?: unknown; overs?: unknown; score_text?: unknown; }): boolean {
  const status = String(row.status || '').trim().toUpperCase();
  if (['LIVE','IN_PROGRESS','INNINGS_BREAK','COMPLETED','COMPLETE','FINISHED','RESULT','CANCELLED','CANCELED','ABANDONED','NO_RESULT'].includes(status)) return true;
  const positive = (value: unknown) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) && Number(value) > 0;
  if (positive(row.runs) || positive(row.wickets) || positive(row.legal_balls)) return true;
  const overs = String(row.overs ?? '').match(/^(\d+)(?:\.(\d))?$/);
  if (overs && (Number(overs[1]) > 0 || Number(overs[2] || 0) > 0)) return true;
  const score = String(row.score_text || '').match(/(\d+)\s*[/\-]\s*(\d+)/);
  return Boolean(score && (Number(score[1]) > 0 || Number(score[2]) > 0));
}
