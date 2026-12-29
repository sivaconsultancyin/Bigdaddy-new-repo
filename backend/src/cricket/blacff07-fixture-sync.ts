import { normalizeProviderMatchStatus } from './provider-live-status';

type AnyRecord = Record<string, any>;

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

export function isTestCricketMatch(formatValue: unknown, tournamentValue: unknown = ''): boolean {
  const evidence = String(formatValue || '') + ' ' + String(tournamentValue || '');
  if (/\bT20I?\b|TWENTY20|BIG\s+BASH|SUPER\s+SMASH|\bODI\b|LIST[\s_-]?A|ONE[\s_-]?DAY/i.test(evidence)) return false;
  return /\bTEST\b|FIRST[\s_-]?CLASS|FOUR[\s_-]?DAY|MULTI[\s_-]?DAY|RED[\s_-]?BALL/i.test(evidence);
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
  const formatEvidence = rawFormat + ' ' + title + ' ' + String(row.tournament ?? row.series_name ?? row.competition ?? row.event_name ?? '');
  if (!id || !matchDate || !teamA || !teamB || teamA.toUpperCase()==='TBC' || teamB.toUpperCase()==='TBC') return null;
  // Prefer explicit limited-overs evidence in the fixture title when the provider
  // mislabels a T20I as TEST. Preserve unknown and missing provider formats too.
  const titleFormatEvidence = title + ' ' + String(row.tournament ?? row.series_name ?? row.competition ?? row.event_name ?? '');
  const providerTestMislabel = rawFormat === 'TEST' && /\bT20I\b|\bODI\b/i.test(titleFormatEvidence);
  const providerSoftball = /SOFTBALL/i.test(`${formatEvidence} ${title}`);
  const format = providerSoftball ? 'SOFTBALL'
    : providerTestMislabel ? (/\bT20I\b/i.test(titleFormatEvidence) ? 'T20' : 'ODI')
    : rawFormat.includes('LEAGUE') || rawFormat.includes('DOMESTIC') ? 'LEAGUE'
    : (rawFormat.replace(/[^A-Z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'UNKNOWN');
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
  const formatEvidence = rawFormat + ' ' + String(fixture.tournament || '');
  const format = /\bT20I?\b|TWENTY20|BIG\s+BASH|SUPER\s+SMASH/i.test(formatEvidence) ? 'T20'
    : /\bODI\b|LIST[\s_-]?A|ONE[\s_-]?DAY/i.test(formatEvidence) ? 'ODI'
    : /\bTEST\b|FIRST[\s_-]?CLASS|FOUR[\s_-]?DAY|MULTI[\s_-]?DAY|RED[\s_-]?BALL/i.test(formatEvidence) ? 'TEST'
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

export function staleBlacff07FixtureKeys(existingKeys: string[], activeKeys: string[]): string[] {
  const active = new Set(activeKeys);
  return existingKeys.filter((key) => key.startsWith('blacff07-') && !active.has(key));
}

