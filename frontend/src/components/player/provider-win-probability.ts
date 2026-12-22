export type NormalizedProviderWinProbability = {
  probabilities: Record<string, number>;
  drawTiePercent: number | null;
  lastUpdatedOver: number | null;
};
function finitePercent(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 100 ? parsed : null;
}
/** Normalize provider team1/team2 fields without estimating or calculating values. */
export function normalizeProviderWinProbability(value: unknown, teamA: string, teamB: string): NormalizedProviderWinProbability | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const existing = source.probabilities && typeof source.probabilities === 'object' && !Array.isArray(source.probabilities)
    ? source.probabilities as Record<string, unknown> : {};
  const first = finitePercent(existing[teamA] ?? source.team1);
  const second = finitePercent(existing[teamB] ?? source.team2);
  if (first === null && second === null) return null;
  const drawTiePercent = finitePercent(source.drawTiePercent ?? source.draw_tie_percent);
  const overValue = source.lastUpdatedOver ?? source.last_updated_over;
  const over = overValue === null || overValue === undefined || overValue === '' ? null : Number(overValue);
  return {
    probabilities: { ...(first === null ? {} : { [teamA]: first }), ...(second === null ? {} : { [teamB]: second }) },
    drawTiePercent,
    lastUpdatedOver: over !== null && Number.isFinite(over) && over >= 0 ? over : null,
  };
}
