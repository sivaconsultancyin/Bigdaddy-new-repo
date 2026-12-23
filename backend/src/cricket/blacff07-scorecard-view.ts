type Row = Record<string, any>;

function inningsRows(snapshot: Row): Row[] {
  return Array.isArray(snapshot.inningsScores) ? snapshot.inningsScores
    : Array.isArray(snapshot.innings_scores) ? snapshot.innings_scores : [];
}

function activeInnings(snapshot: Row, innings: Row[]): Row | undefined {
  const current = Number(snapshot.currentInnings ?? snapshot.current_innings);
  return innings.find((item) => Number(item.innings_number ?? item.inningsNumber) === current)
    || innings[innings.length - 1];
}

function scorecardAvailable(snapshot: Row, innings: Row[]): boolean {
  return snapshot.scorecardAvailable === true || snapshot.scorecard_available === true
    || innings.some((item) => (Array.isArray(item.batting) && item.batting.length > 2)
      || (Array.isArray(item.bowling) && item.bowling.length > 2)
      || (Array.isArray(item.fall_of_wickets) && item.fall_of_wickets.length > 0));
}

function scoreStatus(snapshot: Row): { status: string; stale: boolean } {
  const status = String(snapshot.status ?? 'UNKNOWN').toUpperCase();
  const timestampValue = Object.prototype.hasOwnProperty.call(snapshot, 'updatedAt') ? snapshot.updatedAt : snapshot.last_synced_at;
  const updatedAt = Date.parse(String(timestampValue ?? ''));
  const age = Date.now() - updatedAt;
  const stale = ['LIVE','INNINGS_BREAK'].includes(status) && (!Number.isFinite(updatedAt) || age < -120_000 || age > 3 * 60_000);
  return { status: stale ? 'UNKNOWN' : status, stale };
}

function basePayload(snapshot: Row, innings: Row[]): Row {
  const battingTeam = snapshot.battingTeam ?? snapshot.batting_team ?? null;
  const freshness = scoreStatus(snapshot);
  const predictions = snapshot.raw_payload?.predictions ?? snapshot.rawPayload?.predictions ?? {};
  return {
    match_id: String(snapshot.matchId ?? snapshot.external_match_id ?? ''),
    status: freshness.status,
    score_stale: freshness.stale,
    title: snapshot.tournament ?? snapshot.title ?? null,
    current_score: {
      display: snapshot.scoreText ?? snapshot.score_text ?? 'Score not available',
      team: battingTeam,
      runs: Number.isInteger(snapshot.runs) ? snapshot.runs : null,
      wickets: Number.isInteger(snapshot.wickets) ? snapshot.wickets : null,
      overs: snapshot.overs ?? null,
    },
    overs: snapshot.overs ?? null,
    run_rate: snapshot.runRate ?? snapshot.run_rate ?? null,
    current_innings: snapshot.currentInnings ?? snapshot.current_innings ?? null,
    target: snapshot.target ?? null,
    batting_team: battingTeam,
    bowling_team: snapshot.bowlingTeam ?? snapshot.bowling_team ?? null,
    score_text: snapshot.scoreText ?? snapshot.score_text ?? 'Score not available',
    scorecard_available: scorecardAvailable(snapshot, innings),
    scorecard_status: scorecardAvailable(snapshot, innings) ? 'available' : 'unavailable',
    scorecard_message: snapshot.scorecardMessage ?? snapshot.scorecard_message ?? null,
    match_format: predictions.match_format ?? snapshot.matchFormat ?? snapshot.format ?? null,
    win_probability: predictions.win_probability ?? snapshot.winProbability ?? null,
    ball_by_ball: Array.isArray(predictions.ball_by_ball) ? predictions.ball_by_ball : Array.isArray(snapshot.ballByBall) ? snapshot.ballByBall : [],
    probability_timeline: Array.isArray(predictions.probability_timeline) ? predictions.probability_timeline : Array.isArray(snapshot.probabilityTimeline) ? snapshot.probabilityTimeline : [],
  };
}

/** Compact, read-only response for the Admin Scorecard live header. */
export function buildCachedLiveScoreResponse(snapshot: Row): Row {
  const innings = inningsRows(snapshot);
  const active = activeInnings(snapshot, innings);
  const base = basePayload(snapshot, innings);
  return {
    success: true,
    data: {
      ...base,
      batting: Array.isArray(active?.live_batting) && active.live_batting.length
        ? active.live_batting.slice(0, 2)
        : Array.isArray(active?.batting) ? active.batting.slice(0, 2) : [],
      bowling: Array.isArray(active?.live_bowling) && active.live_bowling.length
        ? active.live_bowling.slice(0, 2)
        : Array.isArray(active?.bowling) ? active.bowling.slice(0, 2) : [],
    },
  };
}

/** Full, read-only innings scorecard response backed by the shared cache. */
export function buildCachedFullScorecardResponse(snapshot: Row): Row {
  const innings = inningsRows(snapshot);
  const active = activeInnings(snapshot, innings);
  return {
    success: true,
    data: {
      ...basePayload(snapshot, innings),
      innings,
      batting: Array.isArray(active?.batting) ? active.batting : [],
      bowling: Array.isArray(active?.bowling) ? active.bowling : [],
      extras_detail: active?.extras_detail ?? null,
      fall_of_wickets: Array.isArray(active?.fall_of_wickets) ? active.fall_of_wickets : [],
    },
  };
}
