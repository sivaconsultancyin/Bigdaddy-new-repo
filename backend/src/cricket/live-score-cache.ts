type ProviderScoreRow = Record<string, any>;
type LiveScoreSnapshot = {
  matchId: string; externalMatchId: string; status: string; runs: number | null; wickets: number | null;
  overs: string | null; legalBalls: number | null; runRate: number | null; target: number | null;
  currentInnings: number | null; scoreText: string; battingTeam: string | null; bowlingTeam: string | null;
  scorecardAvailable: boolean; scorecardMessage: string | null; updatedAt: string;
};
const scores = new Map<string, LiveScoreSnapshot>();
const MAX_ENTRIES = 100;
const MAX_AGE_MS = 30 * 60 * 1000;
export function publishProviderLiveScores(rows: ProviderScoreRow[]): void {
  const now = new Date().toISOString();
  for (const row of rows) {
    const externalMatchId = String(row?.external_match_id || '').trim();
    if (!externalMatchId) continue;
    const matchId = 'feed-blacff07-' + externalMatchId;
    scores.set(matchId, {
      matchId, externalMatchId, status: String(row.status || 'UNKNOWN').toUpperCase(),
      runs: Number.isInteger(row.runs) ? row.runs : null,
      wickets: Number.isInteger(row.wickets) ? row.wickets : null,
      overs: row.overs == null ? null : String(row.overs),
      legalBalls: Number.isInteger(row.legal_balls) ? row.legal_balls : null,
      runRate: Number.isFinite(Number(row.run_rate)) ? Number(row.run_rate) : null,
      target: Number.isInteger(row.target) ? row.target : null,
      currentInnings: Number.isInteger(row.current_innings) ? row.current_innings : null,
      scoreText: String(row.score_text || 'Score not available'),
      battingTeam: row.batting_team || null, bowlingTeam: row.bowling_team || null,
      scorecardAvailable: row.scorecard_available === true,
      scorecardMessage: row.scorecard_message || null, updatedAt: now,
    });
  }
  const cutoff = Date.now() - MAX_AGE_MS;
  for (const [id, score] of scores) if (Date.parse(score.updatedAt) < cutoff) scores.delete(id);
  while (scores.size > MAX_ENTRIES) {
    const oldest = scores.keys().next().value;
    if (!oldest) break;
    scores.delete(oldest);
  }
}
export function getProviderLiveScores(): LiveScoreSnapshot[] {
  return [...scores.values()].map(score => ({ ...score }));
}
