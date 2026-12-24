import { normalizeProviderMatchStatus } from './provider-live-status';

export type ProviderMatchSettlement =
  | { kind: 'WINNER'; selection: 'A' | 'B'; winner: string; providerResult: string }
  | { kind: 'VOID'; reason: 'ABANDONED' | 'NO_RESULT' | 'TIED' | 'DRAWN'; providerResult: string };

type Row = Record<string, any>;

function unwrap(value: any): Row {
  const data = value?.data ?? value ?? {};
  return data?.match && typeof data.match === 'object' ? data.match : data;
}

function text(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

function compact(value: unknown): string {
  return String(value ?? '').toLocaleLowerCase('en').replace(/[^a-z0-9]/g, '');
}

function matchTeam(value: unknown, teamA: string, teamB: string): 'A' | 'B' | null {
  const key = compact(value);
  if (!key) return null;
  if (key === compact(teamA)) return 'A';
  if (key === compact(teamB)) return 'B';
  return null;
}

/**
 * Resolve only an explicit provider final result. Win probability, score
 * progression, innings completion heuristics, and team order are not results.
 */
export function resolveProviderMatchSettlement(row: Row): ProviderMatchSettlement | null {
  const status = normalizeProviderMatchStatus(row?.status);
  if (status !== 'COMPLETED' && status !== 'CANCELLED') return null;

  const teamA = text(row?.team_a, row?.teamA);
  const teamB = text(row?.team_b, row?.teamB);
  if (!teamA || !teamB || compact(teamA) === compact(teamB)) return null;

  const score = unwrap(row?.raw_payload?.score);
  const fixture = row?.raw_payload?.fixture || {};
  const nestedResult = score?.result && typeof score.result === 'object' ? score.result : {};
  const resultText = text(
    score?.result, score?.match_result, score?.result_text, score?.status,
    fixture?.result, fixture?.status,
  );
  const evidence = [resultText, text(row?.provider_result), text(row?.winner_team)].filter(Boolean).join(' | ');
  const evidenceKey = compact(evidence);

  // Cancellation/tie/no-result states take precedence over any stale winner field.
  if (evidenceKey.includes('noresult') || evidenceKey.includes('abandoned')
    || evidenceKey.includes('cancelled') || evidenceKey.includes('canceled')
    || evidenceKey.includes('washedout') || status === 'CANCELLED') {
    return { kind: 'VOID', reason: evidenceKey.includes('abandoned') ? 'ABANDONED' : 'NO_RESULT', providerResult: evidence || status };
  }
  if (evidenceKey.includes('tied') || evidenceKey.includes('matchtie') || evidenceKey.includes('matchtied')) {
    return { kind: 'VOID', reason: 'TIED', providerResult: evidence };
  }
  if (evidenceKey.includes('drawn') || evidenceKey.includes('matchdraw') || evidenceKey.includes('matchdrawn')) {
    return { kind: 'VOID', reason: 'DRAWN', providerResult: evidence };
  }

  const explicitWinner = [
    score?.winner, score?.winning_team, score?.winningTeam, score?.winner_team,
    score?.winnerTeam, nestedResult?.winner, nestedResult?.winning_team,
    nestedResult?.winningTeam, fixture?.winner, fixture?.winning_team, fixture?.winningTeam,
  ].map((value) => value && typeof value === 'object'
    ? text(value.name, value.team, value.team_name, value.teamName) : text(value))
    .find(Boolean);

  const explicitSelection = matchTeam(explicitWinner, teamA, teamB);
  if (explicitSelection) {
    return {
      kind: 'WINNER', selection: explicitSelection,
      winner: explicitSelection === 'A' ? teamA : teamB,
      providerResult: resultText || explicitWinner!,
    };
  }

  for (const [team, selection] of [[teamA, 'A'], [teamB, 'B']] as const) {
    const key = compact(team);
    if (key && (evidenceKey.includes(key + 'won') || evidenceKey.includes(key + 'wins') || evidenceKey.includes(key + 'win'))) {
      return { kind: 'WINNER', selection, winner: team, providerResult: evidence };
    }
  }
  return null;
}
