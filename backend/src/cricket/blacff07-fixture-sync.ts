import { getBlacff07Config, requestBlacff07 } from './blacff07-cricket-provider';
import { normalizeProviderMatchStatus } from './provider-live-status';
import { parseSupabaseHttpsConfig } from '../db/supabase-https';

type AnyRecord = Record<string, any>;

function getRows(payload: any): AnyRecord[] {
  const rows = payload?.data?.matches ?? payload?.matches ?? payload?.data?.data?.matches;
  return Array.isArray(rows) ? rows : [];
}
function toDate(value: unknown): string | null {
  if (typeof value === 'number' || (typeof value === 'string' && /^\d{10,13}$/.test(value.trim()))) {
    const n = Number(value); const d = new Date(n > 10_000_000_000 ? n : n * 1000);
    if (!Number.isNaN(d.getTime())) return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  }
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const iso = raw.match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso && !Number.isNaN(Date.parse(iso[1] + 'T00:00:00Z'))) return iso[1];
  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(parsed);
  const named = raw.match(/^(\d{1,2})\s+([A-Za-z]{3,})\s+(\d{4})$/);
  if (named) { const d = new Date(named[2] + ' ' + named[1] + ', ' + named[3] + ' 00:00:00 UTC'); if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0,10); }
  return null;
}
function toTime(value: unknown): string | null {
  if (typeof value === 'number' || (typeof value === 'string' && /^\d{10,13}$/.test(value.trim()))) {
    const n = Number(value); const d = new Date(n > 10_000_000_000 ? n : n * 1000);
    if (!Number.isNaN(d.getTime())) return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(d);
  }
  const raw = String(value ?? '').trim(); if (!raw) return null;
  const ist = raw.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)\s*IST/i);
  if (ist) { let h=Number(ist[1])%12; if (ist[4].toUpperCase()==='PM') h+=12; return String(h).padStart(2,'0')+':'+ist[2]+':'+(ist[3]||'00'); }
  if (/^\d{4}-\d{2}-\d{2}T/.test(raw)) { const d=new Date(raw); if (!Number.isNaN(d.getTime())) return new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(d); }
  const m=raw.match(/(?:^|\b)(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?(?:\s*(?:IST|India Standard Time))?/i);
  if (!m) return null; let h=Number(m[1]); if(m[4]){h%=12;if(m[4].toUpperCase()==='PM')h+=12;} if(h>23||Number(m[2])>59)return null;
  return String(h).padStart(2,'0')+':'+m[2]+':'+(m[3]||'00');
}
function firstValue(...values: unknown[]): unknown { return values.find(v=>v!==undefined&&v!==null&&String(v).trim()!==''); }
function venueName(row: AnyRecord): string | null {
  const v=row.venue??row.venueInfo??row.ground??row.stadium??row.location;
  if(typeof v==='string'&&v.trim())return v.trim();
  if(v&&typeof v==='object'){const name=firstValue(v.name,v.venueName,v.ground,v.stadium,v.city);if(name)return String(name).trim();}
  const direct=firstValue(row.venue_name,row.venueName,row.ground_name,row.stadium_name);
  return direct?String(direct).trim():null;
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
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) return null;
  const teams = Array.isArray(row.teams) ? row.teams : [];
  const title = String(row.title ?? row.name ?? '');
  const titleTeams = title.split(/\s+(?:vs\.?|v)\s+/i).map((part: string) => part.split(',')[0].trim()).filter(Boolean);
  const teamA = String(row.team_a ?? row.teamA ?? teams[0] ?? titleTeams[0] ?? '').trim();
  const teamB = String(row.team_b ?? row.teamB ?? teams[1] ?? titleTeams[1] ?? '').trim();
  const scheduleValue = firstValue(row.match_date,row.matchDate,row.date,row.start_time,row.startTime,row.start_timestamp,row.startTimestamp,row.match_start_time,row.matchStartTime,row.match_start_timestamp,row.matchStartTimestamp,row.timestamp,row.start);
  const matchDate = toDate(scheduleValue);
  const startValue = firstValue(row.start_time,row.startTime,row.start_timestamp,row.startTimestamp,row.match_start_time,row.matchStartTime,row.match_start_timestamp,row.matchStartTimestamp,row.start,row.timestamp);
  const rawFormat = String(row.match_format ?? row.format ?? '').trim().toUpperCase().replace(/\s+/g,'_');
  if (!id || !matchDate || !teamA || !teamB || teamA.toUpperCase()==='TBC' || teamB.toUpperCase()==='TBC') return null;
  // Preserve provider-supplied formats instead of maintaining a limited-overs allowlist.
  // This includes Tests, First-Class/Four-Day, List A, T10, franchise leagues and future formats.
  if (!rawFormat) return null;
  const format = rawFormat.includes('LEAGUE') || rawFormat.includes('DOMESTIC') ? 'LEAGUE'
    : rawFormat.replace(/[^A-Z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
  const providerStatus = normalizeProviderMatchStatus(row.status);
  // The upcoming endpoint is a scheduled-fixture feed; unknown labels there
  // must remain scheduled rather than becoming UNKNOWN or disappearing.
  const status = providerStatus === 'UNKNOWN' ? 'SCHEDULED' : providerStatus;
  const tournament = String(row.tournament ?? row.series_name ?? row.competition ?? row.event_name ?? title.split(',').slice(-1)[0] ?? 'Cricket').trim().slice(0,120) || 'Cricket';
  const isWomen = /women/i.test(title + ' ' + teamA + ' ' + teamB);
  const category = isWomen ? 'WOMENS' : format === 'LEAGUE' ? 'LEAGUE'
    : /world cup|qualifier|icc/i.test(tournament) ? 'ICC'
    : /domestic/i.test(rawFormat) ? 'DOMESTIC' : 'INTERNATIONAL';
  return {
    fixture_key: 'blacff07-' + id, tournament, category, format, team_a: teamA.slice(0,100), team_b: teamB.slice(0,100),
    match_date: matchDate, start_time: toTime(startValue), time_zone: 'Asia/Kolkata',
    venue: String(venueName(row) ?? 'To be confirmed').slice(0,160),
    source_name: 'blacff07/cricket-api', source_url: 'https://github.com/blacff07/cricket-api', status,
  };
}

export function toCanonicalPlayerMatch(fixture: AnyRecord): AnyRecord | null {
  const id = String(fixture.fixture_key || '').startsWith('blacff07-')
    ? String(fixture.fixture_key).slice('blacff07-'.length) : '';
  if (!id || !fixture.team_a || !fixture.team_b || !fixture.format) return null;
  const rawFormat = String(fixture.format).toUpperCase();
  const format = /TEST|FIRST_CLASS|FOUR_DAY/.test(rawFormat) ? 'TEST'
    : /ODI|LIST_A|ONE_DAY/.test(rawFormat) ? 'ODI'
    : /T20|TWENTY20/.test(rawFormat) ? 'T20'
    : /LEAGUE|DOMESTIC/.test(rawFormat) ? 'LEAGUE'
    : rawFormat.replace(/[^A-Z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
  const rawStatus = String(fixture.status || 'SCHEDULED').toUpperCase();
  const status = ['LIVE','IN_PROGRESS'].includes(rawStatus) ? 'LIVE'
    : ['INNINGS_BREAK'].includes(rawStatus) ? 'INNINGS_BREAK'
    : ['COMPLETED','COMPLETE','FINISHED','RESULT','NO_RESULT'].includes(rawStatus) ? 'COMPLETED'
    : ['ABANDONED','CANCELLED','CANCELED'].includes(rawStatus) ? 'ABANDONED' : 'SCHEDULED';
  if (status === 'SCHEDULED' && !fixture.match_date) return null;
  return {
    id, source_name: 'blacff07/cricket-api', external_match_id: id,
    tournament: String(fixture.tournament || 'Cricket'), format,
    team_a: fixture.team_a, team_b: fixture.team_b, status,
    match_date: fixture.match_date || null, start_time: fixture.start_time || null,
    time_zone: fixture.time_zone || 'Asia/Kolkata', venue: fixture.venue || 'To be confirmed',
    overs_limit: format === 'ODI' ? 50 : format === 'T20' || format === 'LEAGUE' ? 20 : 0,
    match_category: ['DOMESTIC','LEAGUE'].includes(String(fixture.category || '').toUpperCase()) ? 'DOMESTIC' : 'INTERNATIONAL',
    current_innings: 1, runs: 0, wickets: 0, legal_balls: 0, extras: 0,
    created_by: 'system:cricket-provider', updated_by: 'system:cricket-provider',
    updated_at: new Date().toISOString(),
  };
}

async function saveCanonicalPlayerMatches(fixtures: AnyRecord[]): Promise<number> {
  const config = parseSupabaseHttpsConfig();
  if (!config.configured || !config.valid) throw new Error('CRICKET_DATABASE_NOT_CONFIGURED');
  const { url, apiKey } = config.credentials;
  const normalized = fixtures.map(toCanonicalPlayerMatch).filter((row): row is AnyRecord => Boolean(row));
  if (!normalized.length) return 0;
  const ids = normalized.map(row => String(row.id));
  const lookup = await fetch(url + '/rest/v1/cricket_matches?select=id,status,source_name&id=in.(' + ids.map(encodeURIComponent).join(',') + ')', {
    headers: { apikey: apiKey, Authorization: 'Bearer ' + apiKey, Accept: 'application/json' },
    signal: AbortSignal.timeout(12000),
  });
  if (!lookup.ok) throw new Error('CRICKET_CANONICAL_MATCH_LOOKUP_HTTP_' + lookup.status);
  const existing = await lookup.json() as AnyRecord[];
  const existingById = new Map<string, { status: string; sourceName: string }>((existing || []).map(row => [String(row.id), { status: String(row.status || '').toUpperCase(), sourceName: String(row.source_name || '') }] as [string, { status: string; sourceName: string }]));
  // Fixture refreshes may update schedule metadata but must never downgrade a
  // live or terminal match back to SCHEDULED or erase its score.
  const safeRows = normalized.filter(row => {
    const existing = existingById.get(String(row.id));
    return !existing || (existing.sourceName === 'blacff07/cricket-api' && existing.status === 'SCHEDULED');
  });
  for (let i = 0; i < safeRows.length; i += 100) {
    const response = await fetch(url + '/rest/v1/cricket_matches?on_conflict=id', {
      method: 'POST',
      headers: { apikey: apiKey, Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal', Accept: 'application/json' },
      body: JSON.stringify(safeRows.slice(i, i + 100)),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 1000);
      throw new Error('CRICKET_CANONICAL_MATCH_UPSERT_HTTP_' + response.status + (detail ? ':' + detail : ''));
    }
  }
  return safeRows.length;
}

async function saveCanonicalCompletedProviderMatches(): Promise<number> {
  const config = parseSupabaseHttpsConfig();
  if (!config.configured || !config.valid) throw new Error('CRICKET_DATABASE_NOT_CONFIGURED');
  const { url, apiKey } = config.credentials;
  const response = await fetch(url + '/rest/v1/cricket_provider_live_scores?select=external_match_id,tournament,format,team_a,team_b,match_date,venue,status,runs,wickets,legal_balls,target,current_innings,batting_team,bowling_team,innings_scores,result,last_synced_at&status=in.(COMPLETED,COMPLETE,FINISHED,RESULT,ABANDONED,CANCELLED,CANCELED,NO_RESULT)&order=last_synced_at.desc&limit=2000', {
    headers: { apikey: apiKey, Authorization: 'Bearer ' + apiKey, Accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error('CRICKET_CANONICAL_COMPLETED_READ_HTTP_' + response.status);
  const scores = await response.json() as AnyRecord[];
  const rows = (scores || []).map(score => {
    const id = String(score.external_match_id || '');
    const base = toCanonicalPlayerMatch({
      fixture_key: 'blacff07-' + id, tournament: score.tournament, format: score.format,
      team_a: score.team_a, team_b: score.team_b, match_date: score.match_date,
      venue: score.venue, status: score.status, category: 'INTERNATIONAL',
    });
    if (!base) return null;
    return {
      ...base, status: ['ABANDONED','CANCELLED','CANCELED'].includes(String(score.status).toUpperCase()) ? 'ABANDONED' : 'COMPLETED',
      current_innings: Math.max(1, Math.min(4, Number(score.current_innings) || 1)),
      runs: Number.isInteger(score.runs) ? score.runs : 0,
      wickets: Number.isInteger(score.wickets) ? score.wickets : 0,
      legal_balls: Number.isInteger(score.legal_balls) ? score.legal_balls : 0,
      target: score.target ?? null, batting_team: score.batting_team || null,
      bowling_team: score.bowling_team || null,
      innings_scores: Array.isArray(score.innings_scores) ? score.innings_scores : [],
      result: score.result || null,
      updated_at: score.last_synced_at || new Date().toISOString(),
    };
  }).filter(Boolean) as AnyRecord[];
  if (!rows.length) return 0;
  const ids = rows.map(row => String(row.id));
  const lookup = await fetch(url + '/rest/v1/cricket_matches?select=id,status,source_name&id=in.(' + ids.map(encodeURIComponent).join(',') + ')', {
    headers: { apikey: apiKey, Authorization: 'Bearer ' + apiKey, Accept: 'application/json' },
    signal: AbortSignal.timeout(12000),
  });
  if (!lookup.ok) throw new Error('CRICKET_CANONICAL_COMPLETED_LOOKUP_HTTP_' + lookup.status);
  const existing = await lookup.json() as AnyRecord[];
  const statusById = new Map<string, { status: string; sourceName: string }>((existing || []).map(row => [String(row.id), { status: String(row.status || '').toUpperCase(), sourceName: String(row.source_name || '') }] as [string, { status: string; sourceName: string }]));
  const safeRows = rows.filter(row => {
    const existing = statusById.get(String(row.id));
    return !existing || (existing.sourceName === 'blacff07/cricket-api' && ['SCHEDULED','LIVE','INNINGS_BREAK'].includes(existing.status));
  });
  for (let i = 0; i < safeRows.length; i += 100) {
    const upsert = await fetch(url + '/rest/v1/cricket_matches?on_conflict=id', {
      method: 'POST',
      headers: { apikey: apiKey, Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal', Accept: 'application/json' },
      body: JSON.stringify(safeRows.slice(i, i + 100)),
      signal: AbortSignal.timeout(15000),
    });
    if (!upsert.ok) {
      const detail = (await upsert.text().catch(() => '')).slice(0, 1000);
      throw new Error('CRICKET_CANONICAL_COMPLETED_UPSERT_HTTP_' + upsert.status + (detail ? ':' + detail : ''));
    }
  }
  return safeRows.length;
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
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 1200);
    throw new Error('CRICKET_FIXTURE_SYNC_STORAGE_HTTP_' + response.status + (detail ? ':' + detail : ''));
  }
}

function fixtureSkipReason(row: AnyRecord): string {
  const id = String(row.id ?? row.match_id ?? '').trim();
  if (!id) return 'missing_match_id';
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) return 'invalid_match_id';
  const teams = Array.isArray(row.teams) ? row.teams : [];
  const title = String(row.title ?? row.name ?? '');
  const titleTeams = title.split(/\s+(?:vs\.?|v)\s+/i).map((part: string) => part.split(',')[0].trim()).filter(Boolean);
  const teamA = String(row.team_a ?? row.teamA ?? teams[0] ?? titleTeams[0] ?? '').trim();
  const teamB = String(row.team_b ?? row.teamB ?? teams[1] ?? titleTeams[1] ?? '').trim();
  if (!teamA || !teamB) return 'missing_team_names';
  if (/^tbc$/i.test(teamA) || /^tbc$/i.test(teamB)) return 'unresolved_teams';
  if (!toDate(row.match_date ?? row.date)) return 'invalid_or_missing_match_date';
  const rawFormat = String(row.match_format ?? row.format ?? '').trim().toUpperCase().replace(/\s+/g, '_');
  if (!rawFormat) return 'missing_format';
  return 'normalization_rejected';
}

export function staleBlacff07FixtureKeys(existingKeys: string[], activeKeys: string[]): string[] {
  const active = new Set(activeKeys);
  return existingKeys.filter((key) => key.startsWith('blacff07-') && !active.has(key));
}

async function reconcileProviderFixtures(activeKeys: string[]): Promise<number> {
  const config = parseSupabaseHttpsConfig();
  if (!config.configured || !config.valid) throw new Error('CRICKET_DATABASE_NOT_CONFIGURED');
  const { url, apiKey } = config.credentials;
  const headers = { apikey: apiKey, Authorization: 'Bearer ' + apiKey, Accept: 'application/json' };
  const existingResponse = await fetch(url + '/rest/v1/cricket_fixtures?select=fixture_key&source_name=eq.blacff07%2Fcricket-api&limit=2000', {
    method: 'GET', headers, signal: AbortSignal.timeout(15000),
  });
  if (!existingResponse.ok) throw new Error('CRICKET_FIXTURE_RECONCILE_READ_HTTP_' + existingResponse.status);
  const existingRows = await existingResponse.json() as Array<{fixture_key?: string}>;
  const stale = staleBlacff07FixtureKeys((existingRows || []).map(row => String(row.fixture_key || '')), activeKeys);
  for (let i = 0; i < stale.length; i += 100) {
    const params = new URLSearchParams();
    params.set('source_name', 'eq.blacff07/cricket-api');
    params.set('fixture_key', 'in.(' + stale.slice(i, i + 100).join(',') + ')');
    const response = await fetch(url + '/rest/v1/cricket_fixtures?' + params.toString(), {
      method: 'DELETE', headers, signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 800);
      throw new Error('CRICKET_FIXTURE_RECONCILE_DELETE_HTTP_' + response.status + (detail ? ':' + detail : ''));
    }
  }
  return stale.length;
}

export async function syncBlacff07Fixtures(): Promise<{ fetched: number; saved: number; canonicalMatchesSaved: number; canonicalCompletedMatchesSaved: number; skipped: number; pages: number; removed: number; skipReasons: Record<string, number>; skipSamples: Array<Record<string, unknown>> }> {
  if (!getBlacff07Config().enabled) throw new Error('CRICKET_BLACFF07_PROVIDER_DISABLED');
  const first = await requestBlacff07('upcoming-matches', undefined, { query: { page: '1', per_page: '50' } }) as AnyRecord;
  const pagination = first?.data?.pagination ?? first?.pagination;
  if (first?.success !== true || Number(first?.code) !== 200 || !pagination || !Number.isFinite(Number(pagination.total))) {
    throw new Error('CRICKET_FIXTURE_SYNC_INVALID_PROVIDER_SNAPSHOT');
  }
  const firstRows = getRows(first);
  const requestedPages = Math.max(1, Number(pagination.total_pages ?? 1) || 1);
  if (requestedPages > 20) throw new Error('CRICKET_FIXTURE_SYNC_PAGE_LIMIT_EXCEEDED');
  const pages = requestedPages;
  const all = [...firstRows];
  for (let page = 2; page <= pages; page++) {
    const payload = await requestBlacff07('upcoming-matches', undefined, { query: { page: String(page), per_page: '50' } });
    all.push(...getRows(payload));
  }
  if (all.length < Number(pagination.total)) throw new Error('CRICKET_FIXTURE_SYNC_INCOMPLETE_PROVIDER_SNAPSHOT');
  const today = indiaDateKey();
  const normalized = all.map(normalizeBlacff07Fixture).filter((x): x is AnyRecord => Boolean(x))
    .filter((fixture) => fixture.match_date >= today);
  const skipReasons: Record<string, number> = {};
  const skipSamples: Array<Record<string, unknown>> = [];
  for (const row of all) {
    const fixture = normalizeBlacff07Fixture(row);
    const reason = !fixture ? fixtureSkipReason(row)
      : fixture.match_date < today ? 'past_fixture'
      : 'normalization_rejected';
    if (!fixture || fixture.match_date < today) {
      skipReasons[reason] = (skipReasons[reason] || 0) + 1;
      if (skipSamples.filter(sample => sample.reason === reason).length < 3) {
        skipSamples.push({
          reason,
          keys: Object.keys(row).slice(0, 60).join(','),
          id: String(row.id ?? row.match_id ?? '').slice(0, 80),
          title: String(row.title ?? row.name ?? '').slice(0, 120),
          dateFields: JSON.stringify(Object.fromEntries(Object.entries(row).filter(([key]) => /date|time|start|scheduled|timestamp/i.test(key)).slice(0, 20))).slice(0, 600),
          formatFields: JSON.stringify(Object.fromEntries(Object.entries(row).filter(([key]) => /format|type|match/i.test(key)).slice(0, 20))).slice(0, 600),
        });
      }
    }
  }
  for (let i = 0; i < normalized.length; i += 100) await saveFixtures(normalized.slice(i, i + 100));
  const canonicalMatchesSaved = await saveCanonicalPlayerMatches(normalized);
  const canonicalCompletedMatchesSaved = await saveCanonicalCompletedProviderMatches();
  const removed = await reconcileProviderFixtures(normalized.map(row => String(row.fixture_key)));
  return { fetched: all.length, saved: normalized.length, canonicalMatchesSaved, canonicalCompletedMatchesSaved, skipped: all.length - normalized.length, pages, removed, skipReasons, skipSamples };
}
