import { getBlacff07Config, requestBlacff07 } from './blacff07-cricket-provider';
import { parseSupabaseHttpsConfig } from '../db/supabase-https';

type AnyRecord = Record<string, any>;

function getRows(payload: any): AnyRecord[] {
  const rows = payload?.data?.matches ?? payload?.matches ?? payload?.data?.data?.matches;
  return Array.isArray(rows) ? rows : [];
}
function toDate(value: unknown): string | null {
  const raw = String(value ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const d = new Date(raw + 'T00:00:00Z');
  return Number.isNaN(d.getTime()) ? null : raw;
}
function toTime(value: unknown): string | null {
  const raw = String(value ?? '');
  const ist = raw.match(/(\d{1,2}):(\d{2})\s*(AM|PM)\s*IST/i);
  if (!ist) return null;
  let hour = Number(ist[1]) % 12;
  if (ist[3].toUpperCase() === 'PM') hour += 12;
  return String(hour).padStart(2,'0') + ':' + ist[2] + ':00';
}
function indiaDateKey(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const part = (type: string) => parts.find(item => item.type === type)?.value || '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function normalizeBlacff07Fixture(row: AnyRecord): AnyRecord | null {
  const id = String(row.id ?? row.match_id ?? '').trim();
  const teams = Array.isArray(row.teams) ? row.teams : [];
  const title = String(row.title ?? row.name ?? '');
  const titleTeams = title.split(/\s+(?:vs\.?|v)\s+/i).map((part: string) => part.split(',')[0].trim()).filter(Boolean);
  const teamA = String(row.team_a ?? row.teamA ?? teams[0] ?? titleTeams[0] ?? '').trim();
  const teamB = String(row.team_b ?? row.teamB ?? teams[1] ?? titleTeams[1] ?? '').trim();
  const matchDate = toDate(row.match_date ?? row.date);
  const rawFormat = String(row.match_format ?? row.format ?? '').trim().toUpperCase().replace(/\s+/g,'_');
  if (!id || !matchDate || !teamA || !teamB || teamA.toUpperCase()==='TBC' || teamB.toUpperCase()==='TBC') return null;
  if (rawFormat === 'TEST' || rawFormat.includes('TEST_MATCH')) return null;
  const format = rawFormat === 'ODI' ? 'ODI'
    : rawFormat === 'T20I' ? 'T20I'
    : rawFormat === 'T20' ? 'T20'
    : rawFormat === 'FIRST_CLASS' ? 'FIRST_CLASS'
    : rawFormat === 'LIST_A' ? 'LIST_A'
    : rawFormat.includes('LEAGUE') || rawFormat.includes('DOMESTIC') ? 'LEAGUE' : null;
  if (!format) return null;
  const statusRaw = String(row.status ?? '').toUpperCase();
  const status = statusRaw.includes('LIVE') || statusRaw.includes('IN PROGRESS') ? 'LIVE'
    : statusRaw.includes('COMPLETED') || statusRaw.includes('RESULT') || statusRaw.includes('FINISHED') ? 'COMPLETED'
    : statusRaw.includes('CANCEL') || statusRaw.includes('ABANDON') ? 'CANCELLED' : 'SCHEDULED';
  const tournament = String(row.tournament ?? row.series_name ?? row.competition ?? row.event_name ?? title.split(',').slice(-1)[0] ?? 'Cricket').trim().slice(0,120) || 'Cricket';
  const isWomen = /women/i.test(title + ' ' + teamA + ' ' + teamB);
  const category = isWomen ? 'WOMENS' : format === 'LEAGUE' ? 'LEAGUE'
    : /world cup|qualifier|icc/i.test(tournament) ? 'ICC'
    : /domestic/i.test(rawFormat) ? 'DOMESTIC' : 'INTERNATIONAL';
  return {
    fixture_key: 'blacff07-' + id, tournament, category, format, team_a: teamA.slice(0,100), team_b: teamB.slice(0,100),
    match_date: matchDate, start_time: toTime(row.start_time), time_zone: 'Asia/Kolkata',
    venue: String(row.venue ?? 'To be confirmed').slice(0,160),
    source_name: 'blacff07/cricket-api', source_url: 'https://github.com/blacff07/cricket-api', status,
  };
}

async function saveFixtures(rows: AnyRecord[]): Promise<void> {
  const config = parseSupabaseHttpsConfig();
  if (!config.configured || !config.valid) throw new Error('CRICKET_DATABASE_NOT_CONFIGURED');
  const { url, apiKey } = config.credentials;
  const response = await fetch(url + '/rest/v1/cricket_fixtures?on_conflict=fixture_key', {
    method: 'POST',
    headers: {
      apikey: apiKey, Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates,return=minimal', Accept: 'application/json',
    },
    body: JSON.stringify(rows),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error('CRICKET_FIXTURE_SYNC_STORAGE_HTTP_' + response.status);
}

function fixtureSkipReason(row: AnyRecord): string {
  const id = String(row.id ?? row.match_id ?? '').trim();
  if (!id) return 'missing_match_id';
  const teams = Array.isArray(row.teams) ? row.teams : [];
  const title = String(row.title ?? row.name ?? '');
  const titleTeams = title.split(/\\s+(?:vs\\.?|v)\\s+/i).map((part: string) => part.split(',')[0].trim()).filter(Boolean);
  const teamA = String(row.team_a ?? row.teamA ?? teams[0] ?? titleTeams[0] ?? '').trim();
  const teamB = String(row.team_b ?? row.teamB ?? teams[1] ?? titleTeams[1] ?? '').trim();
  if (!teamA || !teamB) return 'missing_team_names';
  if (/^tbc$/i.test(teamA) || /^tbc$/i.test(teamB)) return 'unresolved_teams';
  if (!toDate(row.match_date ?? row.date)) return 'invalid_or_missing_match_date';
  const rawFormat = String(row.match_format ?? row.format ?? '').trim().toUpperCase().replace(/\\s+/g,'_');
  if (rawFormat === 'TEST' || rawFormat.includes('TEST_MATCH') || rawFormat === 'FIRST_CLASS') return 'excluded_multi_day_format';
  const supported = ['ODI','T20I','T20','LIST_A'].includes(rawFormat) || rawFormat.includes('LEAGUE') || rawFormat.includes('DOMESTIC');
  if (!supported) return rawFormat ? 'unsupported_format:' + rawFormat.slice(0,40) : 'missing_format';
  return 'normalization_rejected';
}

function fixtureSkipReason(row: AnyRecord): string {
  const id = String(row.id ?? row.match_id ?? '').trim();
  if (!id) return 'missing_match_id';
  const teams = Array.isArray(row.teams) ? row.teams : [];
  const title = String(row.title ?? row.name ?? '');
  const titleTeams = title.split(/\s+(?:vs\.?|v)\s+/i).map((part: string) => part.split(',')[0].trim()).filter(Boolean);
  const teamA = String(row.team_a ?? row.teamA ?? teams[0] ?? titleTeams[0] ?? '').trim();
  const teamB = String(row.team_b ?? row.teamB ?? teams[1] ?? titleTeams[1] ?? '').trim();
  if (!teamA || !teamB) return 'missing_team_names';
  if (/^tbc$/i.test(teamA) || /^tbc$/i.test(teamB)) return 'unresolved_teams';
  if (!toDate(row.match_date ?? row.date)) return 'invalid_or_missing_match_date';
  const rawFormat = String(row.match_format ?? row.format ?? '').trim().toUpperCase().replace(/\s+/g, '_');
  if (rawFormat === 'TEST' || rawFormat.includes('TEST_MATCH') || rawFormat === 'FIRST_CLASS') return 'excluded_multi_day_format';
  const supported = ['ODI', 'T20I', 'T20', 'LIST_A'].includes(rawFormat) || rawFormat.includes('LEAGUE') || rawFormat.includes('DOMESTIC');
  if (!supported) return rawFormat ? 'unsupported_format:' + rawFormat.slice(0, 40) : 'missing_format';
  return 'normalization_rejected';
}

export async function syncBlacff07Fixtures(): Promise<{ fetched: number; saved: number; skipped: number; pages: number; skipReasons: Record<string, number> }> {
  if (!getBlacff07Config().enabled) throw new Error('CRICKET_BLACFF07_PROVIDER_DISABLED');
  const first = await requestBlacff07('upcoming-matches', undefined, { query: { page: '1', per_page: '50' } }) as AnyRecord;
  const firstRows = getRows(first);
  const pages = Math.min(20, Math.max(1, Number(first?.data?.pagination?.total_pages ?? first?.pagination?.total_pages ?? 1) || 1));
  const all = [...firstRows];
  for (let page = 2; page <= pages; page++) {
    const payload = await requestBlacff07('upcoming-matches', undefined, { query: { page: String(page), per_page: '50' } });
    all.push(...getRows(payload));
  }
  const today = indiaDateKey();
  const normalized = all.map(normalizeBlacff07Fixture).filter((x): x is AnyRecord => Boolean(x))
    .filter((fixture) => fixture.match_date >= today && String(fixture.format).toUpperCase() !== 'TEST');
  const skipReasons: Record<string, number> = {};
  for (const row of all) {
    const fixture = normalizeBlacff07Fixture(row);
    const reason = !fixture ? fixtureSkipReason(row)
      : fixture.match_date < today ? 'past_fixture'
      : 'normalization_rejected';
    if (!fixture || fixture.match_date < today) skipReasons[reason] = (skipReasons[reason] || 0) + 1;
  }
  for (let i = 0; i < normalized.length; i += 100) await saveFixtures(normalized.slice(i, i + 100));
  return { fetched: all.length, saved: normalized.length, skipped: all.length - normalized.length, pages, skipReasons };
}
