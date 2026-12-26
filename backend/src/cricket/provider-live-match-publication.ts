/**
 * Build canonical match metadata from a fresh provider live feed.
 *
 * This deliberately excludes every score/scorecard/probability field. Those
 * remain in the transient backend cache; only the fixture identity and
 * descriptive fields required by the existing player match/market APIs are
 * published to cricket_matches.
 */
import { cricketFormatOversLimit, normalizeCricketFeedFormat } from './cricket-format';

export type ProviderLiveMatchMetadata = {
  id: string;
  source_name: string;
  external_match_id: string;
  tournament: string;
  format: string;
  match_category: 'DOMESTIC' | 'INTERNATIONAL';
  team_a: string;
  team_b: string;
  venue: string;
  match_date: string;
  start_time: string | null;
  time_zone: string;
  overs_limit: number;
  team_a_squad: string[];
  team_b_squad: string[];
  team_a_players: string[];
  team_b_players: string[];
  status: 'LIVE' | 'INNINGS_BREAK';
  created_by: string;
  updated_by: string;
};

export function buildProviderLiveMatchMetadataRows(
  scores: Array<Record<string, any>>,
  today: string,
): ProviderLiveMatchMetadata[] {
  const rows: ProviderLiveMatchMetadata[] = [];
  const seen = new Set<string>();
  for (const score of scores || []) {
    const status = String(score?.status || '').trim().toUpperCase();
    if (!['LIVE', 'IN_PROGRESS', 'INNINGS_BREAK'].includes(status)) continue;
    const id = String(score?.matchId || score?.external_match_id || '').trim();
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id) || seen.has(id)) continue;
    const teamA = String(score?.teamA || score?.team_a || '').trim();
    const teamB = String(score?.teamB || score?.team_b || '').trim();
    if (!teamA || !teamB || teamA.toLowerCase() === teamB.toLowerCase()) continue;
    const tournament = String(score?.tournament || 'Cricket').trim().slice(0, 120) || 'Cricket';
    const rawFormat = String(score?.matchFormat || score?.format || '').trim();
    const format = normalizeCricketFeedFormat(rawFormat, tournament) || 'UNKNOWN';
    // Publish every valid provider fixture, even when its format is new or absent.
    // Unknown formats remain visible; format-specific scoring can stay disabled.
    const suppliedDate = String(score?.matchDate || score?.match_date || '');
    const matchDate = /^\d{4}-\d{2}-\d{2}$/.test(suppliedDate) ? suppliedDate : today;
    const suppliedTime = String(score?.startTime || score?.start_time || '');
    const startTime = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(suppliedTime)
      ? (suppliedTime.length === 5 ? `${suppliedTime}:00` : suppliedTime) : null;
    const categoryLabel = `${score?.category || ''} ${tournament}`.toUpperCase();
    const matchCategory = /DOMESTIC|LEAGUE|BIG BASH|SUPER SMASH|IPL|BBL|RANJI|VIJAY HAZARE|SYED MUSHTAQ/.test(categoryLabel)
      ? 'DOMESTIC' : 'INTERNATIONAL';
    rows.push({
      id,
      source_name: 'blacff07/cricket-api',
      external_match_id: id,
      tournament,
      format,
      match_category: matchCategory,
      team_a: teamA.slice(0, 120),
      team_b: teamB.slice(0, 120),
      venue: String(score?.venue || 'To be confirmed').slice(0, 160),
      match_date: matchDate,
      start_time: startTime,
      time_zone: 'Asia/Kolkata',
      overs_limit: cricketFormatOversLimit(format, tournament),
      team_a_squad: [],
      team_b_squad: [],
      team_a_players: [],
      team_b_players: [],
      status: status === 'INNINGS_BREAK' ? 'INNINGS_BREAK' : 'LIVE',
      created_by: 'system:cricket-api',
      updated_by: 'system:cricket-api',
    });
    seen.add(id);
  }
  return rows;
}
/** Build the canonical fixture lookup by provider match ID. Existing admin-created
 * canonical rows may have a different source_name, so source filters must not
 * hide a match whose ID is already shared with the provider feed.
 */
export function buildProviderLiveMatchLookupPath(matchIds: string[]): string {
  const ids = [...new Set((matchIds || []).map((id) => String(id || '').trim())
    .filter((id) => /^[A-Za-z0-9_-]{1,80}$/.test(id)))];
  if (!ids.length) throw new Error('PROVIDER_LIVE_MATCH_IDS_REQUIRED');
  return `cricket_matches?select=id,status,tournament,format,overs_limit,team_a,team_b,match_date,updated_at&id=in.(${ids.map(encodeURIComponent).join(',')})&limit=200`;
}
