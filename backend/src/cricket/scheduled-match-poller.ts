import { normalizeProviderMatchStatus } from './provider-live-status';

export type ScheduledFixtureTime = { match_date?: string | null; start_time?: string | null; time_zone?: string | null; };

export function scheduledFixtureStartAt(fixture: ScheduledFixtureTime): number | null {
  const date = String(fixture.match_date || '').trim(), time = String(fixture.start_time || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !time) return null;
  if (time.includes('T')) { const parsed = Date.parse(time); return Number.isFinite(parsed) ? parsed : null; }
  const match = time.match(/^(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return null;
  const hour = Number(match[1]), minute = Number(match[2]), second = Number(match[3] || 0);
  const [year, month, day] = date.split('-').map(Number);
  if (hour > 23 || minute > 59 || second > 59) return null;
  const wallClockUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(wallClockUtc);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  const timeZone = String(fixture.time_zone || 'Asia/Kolkata').trim();
  try {
    const formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    let candidate = wallClockUtc;
    // Resolve the provider's local wall-clock time in its IANA timezone, including DST offsets.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const parts = Object.fromEntries(formatter.formatToParts(new Date(candidate))
        .filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]));
      const renderedUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
      const next = wallClockUtc - (renderedUtc - candidate);
      if (next === candidate) break;
      candidate = next;
    }
    const finalParts = Object.fromEntries(formatter.formatToParts(new Date(candidate))
      .filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]));
    if (finalParts.year !== year || finalParts.month !== month || finalParts.day !== day ||
        finalParts.hour !== hour || finalParts.minute !== minute || finalParts.second !== second) return null;
    return candidate;
  } catch {
    return null;
  }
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
  // Cricbuzz can return a final result as natural-language status text, e.g.
  // "India won by 5 wickets". Do not drop that response before settlement.
  if (['LIVE','IN_PROGRESS','INNINGS_BREAK','COMPLETED','COMPLETE','FINISHED','RESULT','CANCELLED','CANCELED','ABANDONED','NO_RESULT'].includes(status)
    || ['COMPLETED','CANCELLED'].includes(normalizeProviderMatchStatus(status))) return true;
  const positive = (value: unknown) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) && Number(value) > 0;
  if (positive(row.runs) || positive(row.wickets) || positive(row.legal_balls)) return true;
  const overs = String(row.overs ?? '').match(/^(\d+)(?:\.(\d))?$/);
  if (overs && (Number(overs[1]) > 0 || Number(overs[2] || 0) > 0)) return true;
  const score = String(row.score_text || '').match(/(\d+)\s*[/\-]\s*(\d+)/);
  return Boolean(score && (Number(score[1]) > 0 || Number(score[2]) > 0));
}
