type AnyRow = Record<string, any>;

const MAX_CRICKET_FIXTURES = 2_000;
const cricketFixtures = new Map<string, AnyRow>();

function boundedSet(map: Map<string, AnyRow>, key: string, value: AnyRow, max: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (!oldest) break;
    map.delete(oldest);
  }
}

function matchId(row: AnyRow): string {
  const raw = String(row?.id ?? row?.match_id ?? row?.external_match_id ?? row?.fixture_key ?? '').trim();
  return raw.startsWith('blacff07-') ? raw.slice('blacff07-'.length) : raw;
}

export function upsertCricketFixtures(input: unknown[]): number {
  let accepted = 0;
  for (const source of input) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
    const row = source as AnyRow;
    const id = matchId(row);
    const teamA = String(row.team_a ?? row.teamA ?? row.teams?.[0] ?? '').trim();
    const teamB = String(row.team_b ?? row.teamB ?? row.teams?.[1] ?? '').trim();
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id) || !teamA || !teamB || teamA.toLowerCase() === teamB.toLowerCase()) continue;
    const previous = cricketFixtures.get(id) || {};
    const status = String(row.status ?? previous.status ?? 'SCHEDULED').toUpperCase();
    const normalized = {
      ...previous,
      id,
      fixture_key: 'blacff07-' + id,
      source_name: 'blacff07/cricket-api',
      tournament: String(row.tournament ?? row.series_name ?? previous.tournament ?? 'Cricket').slice(0, 120),
      category: String(row.category ?? previous.category ?? 'INTERNATIONAL').toUpperCase(),
      format: String(row.format ?? row.match_format ?? previous.format ?? 'UNKNOWN').toUpperCase(),
      team_a: teamA.slice(0, 100),
      team_b: teamB.slice(0, 100),
      match_date: String(row.match_date ?? row.matchDate ?? row.date ?? previous.match_date ?? '').slice(0, 10),
      start_time: String(row.start_time ?? row.startTime ?? previous.start_time ?? ''),
      time_zone: String(row.time_zone ?? row.timeZone ?? previous.time_zone ?? 'Asia/Kolkata'),
      venue: String(row.venue ?? previous.venue ?? 'To be confirmed').slice(0, 160),
      status,
      updated_at: String(row.updated_at ?? row.updatedAt ?? new Date().toISOString()),
    };
    boundedSet(cricketFixtures, id, normalized, MAX_CRICKET_FIXTURES);
    accepted += 1;
  }
  return accepted;
}

export function getCricketFixtures(): AnyRow[] {
  return [...cricketFixtures.values()].sort((a, b) =>
    String(a.match_date || '').localeCompare(String(b.match_date || '')) ||
    String(a.start_time || '').localeCompare(String(b.start_time || '')));
}

export function getCricketFixture(id: string): AnyRow | null {
  return cricketFixtures.get(String(id)) || null;
}


export function resetSportsPushCacheForTests(): void {
  cricketFixtures.clear();
}
