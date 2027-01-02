import { isCompletedByProviderInnings, isTerminalProviderMatchStatus, normalizeProviderMatchStatus, preserveTerminalProviderMatchStatus } from './provider-live-status';
import { broadcastCricketLiveScores } from '../services/realtime-ws.service';
import { getCricketLiveScoreSnapshot, setCricketLiveScoreSnapshot } from './cricket-live-score-cache';
import { cricketFormatOversLimit, normalizeCricketFeedFormat } from './cricket-format';

type Row = Record<string, any>;
const SOURCE_NAME = 'blacff07/cricket-api';
const SOURCE_URL = 'https://github.com/blacff07/cricket-api';
const TEAM_NAME_ALIASES: Record<string, string> = {
  BANW: 'Bangladesh Women', 'BAN-W': 'Bangladesh Women', BDW: 'Bangladesh Women',
  NZW: 'New Zealand Women', 'NZ-W': 'New Zealand Women',
  INDW: 'India Women', 'IND-W': 'India Women', AUSW: 'Australia Women', 'AUS-W': 'Australia Women',
  ENGW: 'England Women', 'ENG-W': 'England Women', RSAW: 'South Africa Women', 'SA-W': 'South Africa Women',
  PAKW: 'Pakistan Women', 'PAK-W': 'Pakistan Women', SLW: 'Sri Lanka Women', 'SL-W': 'Sri Lanka Women',
  WIW: 'West Indies Women', 'WI-W': 'West Indies Women', IREW: 'Ireland Women', 'IRE-W': 'Ireland Women',
  ZIMW: 'Zimbabwe Women', 'ZIM-W': 'Zimbabwe Women', AFGW: 'Afghanistan Women', 'AFG-W': 'Afghanistan Women',
  IND: 'India', AUS: 'Australia', ENG: 'England', NZ: 'New Zealand', BAN: 'Bangladesh',
  PAK: 'Pakistan', SA: 'South Africa', RSA: 'South Africa', SL: 'Sri Lanka', WI: 'West Indies',
  IRE: 'Ireland', ZIM: 'Zimbabwe', AFG: 'Afghanistan', NED: 'Netherlands', SCO: 'Scotland',
  UAE: 'United Arab Emirates', USA: 'United States', NEP: 'Nepal', OMAN: 'Oman',
  ADS: 'Adelaide Strikers', SYT: 'Sydney Thunder',
  RCBNG: 'Real Challengers Bengaluru', PGF: 'Punjab Golden Fighters',
};
function resolveTeamAlias(value: unknown): string {
  const raw = textValue(value);
  if (!raw) return '';
  const key = raw.toUpperCase().replace(/\s+/g, '').replace(/[._]/g, '-');
  return TEAM_NAME_ALIASES[key] || raw;
}
function titleTeamAliases(title: string): string[] {
  // Compact live titles may repeat both team codes before the score, e.g.
  // "RSA RSA 247 ENG ENG 8-0 Day 1". Recover exactly two distinct known teams
  // from the title rather than requiring one code on each side of the score.
  const tokens = title.toUpperCase().match(/[A-Z]+(?:-[A-Z]+)?/g) || [];
  const aliases = [...new Set(tokens
    .map((token) => TEAM_NAME_ALIASES[token])
    .filter((team): team is string => Boolean(team)))];
  if (aliases.length === 2) return aliases;

  // For titles containing extra competition/team aliases, keep the stricter
  // score-relative fallback to avoid guessing which two teams are playing.
  const scoreAt = title.search(/\b\d{1,4}\s*[-/]\s*\d{1,2}\b/);
  if (scoreAt < 0) return [];
  const before = title.slice(0, scoreAt);
  const after = title.slice(scoreAt).replace(/^\s*\d{1,4}\s*[-/]\s*\d{1,2}\b/, '');
  const findAlias = (part: string): string => {
    const partTokens = part.toUpperCase().match(/[A-Z]+(?:-[A-Z]+)?/g) || [];
    for (const token of partTokens) if (TEAM_NAME_ALIASES[token]) return TEAM_NAME_ALIASES[token];
    return '';
  };
  const first = findAlias(before), second = findAlias(after);
  return first && second && first !== second ? [first, second] : [];
}


function unwrap(payload: any): Row {
  const data = payload?.data ?? payload;
  return (data?.match && typeof data.match === 'object') ? data.match : data || {};
}
function textValue(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}
function parseOvers(value: unknown): { overs: string; legalBalls: number | null } {
  const raw = String(value ?? '').trim();
  const match = raw.match(/^(\d{1,3})(?:\.(\d))?$/);
  if (!match) return { overs: raw, legalBalls: null };
  const completed = Number(match[1]), balls = Number(match[2] || 0);
  if (balls > 5) return { overs: raw, legalBalls: null };
  return { overs: raw, legalBalls: completed * 6 + balls };
}
function scoreFields(payload: any): Row {
  const data = unwrap(payload);
  const score = data?.score && typeof data.score === 'object' ? data.score : {};
  const currentScore = data?.current_score && typeof data.current_score === 'object' ? data.current_score : {};
  const current = data?.current_score ?? score?.current_score ?? score?.summary ?? data?.score_text ?? data?.summary ?? '';
  const currentText = typeof current === 'string' ? current.trim()
    : textValue(current?.display, current?.text, current?.score, current?.summary,
      current?.runs !== undefined && current?.wickets !== undefined
        ? `${current.runs}/${current.wickets}${current?.overs ? ` (${current.overs} Ov)` : ''}` : '');
  const parsed = currentText.match(/(\d{1,4})\s*[\/\-]\s*(\d{1,2})/);
  const rawRuns = data?.runs ?? data?.total_runs ?? score?.runs ?? currentScore?.runs;
  const rawWickets = data?.wickets ?? data?.total_wickets ?? score?.wickets ?? currentScore?.wickets;
  const directRuns = rawRuns === undefined || rawRuns === null || rawRuns === '' ? Number.NaN : Number(rawRuns);
  const directWickets = rawWickets === undefined || rawWickets === null || rawWickets === '' ? Number.NaN : Number(rawWickets);
  const runs = Number.isInteger(directRuns) && directRuns >= 0 ? directRuns : parsed ? Number(parsed[1]) : null;
  const wickets = Number.isInteger(directWickets) && directWickets >= 0 && directWickets <= 10 ? directWickets : parsed ? Number(parsed[2]) : null;
  const overValue = textValue(data?.overs, data?.overs_completed, score?.overs, currentScore?.overs, currentText.match(/\((\d{1,3}\.\d)\s*ov/i)?.[1]);
  const over = parseOvers(overValue);
  const legalBallsRaw = Number(data?.legal_balls ?? data?.balls_bowled ?? score?.legal_balls);
  const legalBalls = Number.isInteger(legalBallsRaw) && legalBallsRaw >= 0 ? legalBallsRaw : over.legalBalls;
  const rawRunRate = data?.run_rate ?? data?.runRate ?? score?.run_rate ?? currentScore?.run_rate;
  const rawWicketRate = data?.wicket_rate ?? data?.wicketRate ?? score?.wicket_rate;
  const rawStrikeRate = data?.strike_rate ?? data?.strikeRate ?? score?.strike_rate;
  const wicketRate = rawWicketRate === undefined || rawWicketRate === null || rawWicketRate === '' ? null : Number(rawWicketRate);
  const strikeRate = rawStrikeRate === undefined || rawStrikeRate === null || rawStrikeRate === '' ? null : Number(rawStrikeRate);
  const runRateRaw = rawRunRate === undefined || rawRunRate === null || rawRunRate === '' ? Number.NaN : Number(rawRunRate);
  const runRate = Number.isFinite(runRateRaw) && runRateRaw >= 0 ? runRateRaw : null;
  const rawTarget = data?.target ?? score?.target;
  const targetRaw = rawTarget === undefined || rawTarget === null || rawTarget === '' ? Number.NaN : Number(rawTarget);
  let target = Number.isInteger(targetRaw) && targetRaw > 0 ? targetRaw : null;
  const rawInnings = data?.current_innings ?? data?.innings_number ?? score?.innings;
  const inningsRaw = rawInnings === undefined || rawInnings === null || rawInnings === '' ? Number.NaN : Number(rawInnings);
  const explicitCurrent = Number.isInteger(inningsRaw) && inningsRaw >= 1 && inningsRaw <= 4 ? inningsRaw : null;
  const inningsSource = Array.isArray(data?.innings) ? data.innings : Array.isArray(data?.innings_scores) ? data.innings_scores : [];
  const inningsScores: Row[] = inningsSource.map((item: Row, index: number) => {
    const number = Number(item?.innings_number ?? item?.inningsNumber ?? item?.innings ?? index + 1);
    const runsValue = Number(item?.runs ?? item?.total_runs);
    const wicketsValue = Number(item?.wickets);
    const overText = textValue(item?.overs, item?.over);
    const parsedOver = parseOvers(overText);
    const ballsValue = Number(item?.legal_balls ?? item?.legalBalls);
    const batting = item?.batting ?? item?.batsmen ?? item?.batters ?? item?.batting_scorecard;
    const bowling = item?.bowling ?? item?.bowlers ?? item?.bowling_scorecard;
    const extrasDetail = item?.extras_detail ?? (item?.extras && typeof item.extras === 'object' ? item.extras : null);
    const fallOfWickets = item?.fall_of_wickets ?? item?.fallOfWickets;
    return {
      innings_number: Number.isInteger(number) && number >= 1 && number <= 4 ? number : index + 1,
      batting_team: textValue(item?.batting_team, item?.battingTeam, item?.team) || null,
      bowling_team: textValue(item?.bowling_team, item?.bowlingTeam) || null,
      runs: Number.isInteger(runsValue) && runsValue >= 0 ? runsValue : null,
      wickets: Number.isInteger(wicketsValue) && wicketsValue >= 0 && wicketsValue <= 10 ? wicketsValue : null,
      overs: overText || null,
      legal_balls: Number.isInteger(ballsValue) && ballsValue >= 0 ? ballsValue : parsedOver.legalBalls,
      extras: item?.extras !== null && item?.extras !== undefined && item?.extras !== '' && Number.isInteger(Number(item.extras)) && Number(item.extras) >= 0 ? Number(item.extras)
        : extrasDetail?.total !== null && extrasDetail?.total !== undefined && extrasDetail?.total !== '' && Number.isInteger(Number(extrasDetail.total)) && Number(extrasDetail.total) >= 0 ? Number(extrasDetail.total) : null,
      extras_detail: extrasDetail && typeof extrasDetail === 'object' ? extrasDetail : null,
      target: Number.isInteger(Number(item?.target)) && Number(item?.target) > 0 ? Number(item.target) : null,
      batting: Array.isArray(batting) ? batting : [],
      bowling: Array.isArray(bowling) ? bowling : [],
      fall_of_wickets: Array.isArray(fallOfWickets) ? fallOfWickets : [],
      completed: item?.completed === true || item?.is_completed === true || item?.isCompleted === true,
    };
  }).filter((item: Row) => item.runs !== null && item.wickets !== null && item.batting_team);
  const currentInnings = explicitCurrent ?? (inningsScores.length ? inningsScores[inningsScores.length - 1].innings_number : null);
  // Some provider scorecards omit the top-level chase target. Recover it from
  // the first innings total before the normalized snapshot reaches the odds engine.
  if (target === null && currentInnings === 2) {
    const firstInnings = inningsScores.find((item: Row) => Number(item.innings_number) === 1);
    const firstInningsRuns = Number(firstInnings?.runs);
    if (Number.isInteger(firstInningsRuns) && firstInningsRuns >= 0) target = firstInningsRuns + 1;
  }
  // The compact /live endpoint may return only the current batters/bowlers. Keep
  // them as a partial innings until /score supplies the complete innings array.
  if (!inningsScores.length && (Array.isArray(data?.batting) || Array.isArray(data?.bowling))) {
    inningsScores.push({
      innings_number: currentInnings || 1,
      batting_team: textValue(data?.batting_team, data?.battingTeam, currentScore?.team) || null,
      bowling_team: textValue(data?.bowling_team, data?.bowlingTeam) || null,
      runs, wickets, overs: over.overs || null, legal_balls: legalBalls, target,
      extras: null, extras_detail: data?.extras_detail || null,
      batting: Array.isArray(data?.batting) ? data.batting : [],
      bowling: Array.isArray(data?.bowling) ? data.bowling : [],
      live_batting: Array.isArray(data?.batting) ? data.batting : [],
      live_bowling: Array.isArray(data?.bowling) ? data.bowling : [],
      fall_of_wickets: Array.isArray(data?.fall_of_wickets) ? data.fall_of_wickets : [],
      completed: false,
    });
  }
  return {
    score_text: currentText || (runs !== null && wickets !== null ? runs + '/' + wickets : 'Score not available'),
    wicket_rate: wicketRate !== null && Number.isFinite(wicketRate) && wicketRate >= 0 ? wicketRate : null,
    strike_rate: strikeRate !== null && Number.isFinite(strikeRate) && strikeRate >= 0 ? strikeRate : null,
    runs, wickets, overs: over.overs || null, legal_balls: legalBalls, run_rate: runRate, target, current_innings: currentInnings,
    batting_team: textValue(data?.batting_team, data?.battingTeam, score?.batting_team, currentScore?.team, currentScore?.batting_team) || null,
    bowling_team: textValue(data?.bowling_team, data?.bowlingTeam, score?.bowling_team, currentScore?.bowling_team) || null,
    scorecard_available: data?.scorecard_available === true || data?.scorecardAvailable === true,
    scorecard_message: textValue(data?.scorecard_message, data?.scorecardMessage) || null,
    scorecard_status: textValue(data?.scorecard_status, data?.scorecardStatus) || null,
    innings_scores: inningsScores,
  };
}

export function isProviderScorePersistenceStatus(status: unknown): boolean {
  return ['LIVE', 'COMPLETED', 'CANCELLED', 'UNKNOWN'].includes(String(status ?? '').toUpperCase());
}

export function normalizePlayerMatchInnings(value: unknown, fallback: unknown = 1): number {
  const supplied = Number(value);
  const backup = Number(fallback);
  const selected = Number.isInteger(supplied) && supplied >= 1 ? supplied : backup;
  // cricket_matches.current_innings supports all four Test innings.
  return Number.isInteger(selected) ? Math.max(1, Math.min(4, selected)) : 1;
}

/** A failed provider envelope is not a score update and must never refresh score freshness. */
export function isSuccessfulProviderScorePayload(payload: any): boolean {
  if (!payload || typeof payload !== 'object') return false;
  if (payload.success === false) return false;
  if (payload.code !== undefined && Number(payload.code) !== 200) return false;
  if (payload.success !== undefined && payload.success !== true) return false;
  return true;
}

/** Keep full scorecard rows when the next compact live poll has fewer player rows. */
export function mergeProviderScorecardDetails(row: Row, previousSnapshot: Row | null | undefined): Row {
  if (!previousSnapshot) return row;
  const previousPredictions = previousSnapshot.raw_payload?.predictions
    || previousSnapshot.rawPayload?.predictions || {
      win_probability: previousSnapshot.winProbability ?? null,
      ball_by_ball: Array.isArray(previousSnapshot.ballByBall) ? previousSnapshot.ballByBall : [],
      probability_timeline: Array.isArray(previousSnapshot.probabilityTimeline) ? previousSnapshot.probabilityTimeline : [],
    };
  const incomingPredictions = row.raw_payload?.predictions || {};
  const mergeEvents = (prior: unknown, incoming: unknown) => {
    const values = [...(Array.isArray(prior) ? prior : []), ...(Array.isArray(incoming) ? incoming : [])];
    const byId = new Map<string, Row>();
    for (const event of values) {
      if (!event || typeof event !== 'object') continue;
      const coordinates = [event.innings ?? event.innings_id, event.over, event.ball];
      const fallback = coordinates.every((value: unknown) => value !== null && value !== undefined)
        ? coordinates.join(':')
        : [event.timestamp ?? event.eventTime ?? '', event.text ?? event.commText ?? ''].join('|');
      const key = String(event.event_id ?? event.eventId ?? fallback);
      if (!key || key === '|' || key === '::') continue;
      byId.set(key, event);
    }
    return [...byId.values()].slice(-600);
  };
  const mergedPredictions = {
    ...previousPredictions,
    ...incomingPredictions,
    match_format: incomingPredictions.match_format ?? previousPredictions.match_format ?? null,
    win_probability: incomingPredictions.win_probability ?? previousPredictions.win_probability ?? null,
    ball_by_ball: mergeEvents(previousPredictions.ball_by_ball, incomingPredictions.ball_by_ball),
    probability_timeline: mergeEvents(previousPredictions.probability_timeline, incomingPredictions.probability_timeline),
  };
  const rawPayload = { ...(row.raw_payload || {}), predictions: mergedPredictions };
  const previousInnings = Array.isArray(previousSnapshot.innings_scores)
    ? previousSnapshot.innings_scores
    : Array.isArray(previousSnapshot.inningsScores) ? previousSnapshot.inningsScores : [];
  const incomingInnings = Array.isArray(row.innings_scores) ? row.innings_scores : [];
  const merged = new Map<number, Row>();
  for (const [index, value] of previousInnings.entries()) {
    const number = Number(value?.innings_number ?? value?.inningsNumber ?? index + 1);
    if (Number.isInteger(number) && number >= 1 && number <= 4) merged.set(number, { ...value, innings_number: number });
  }
  for (const [index, value] of incomingInnings.entries()) {
    const number = Number(value?.innings_number ?? value?.inningsNumber ?? index + 1);
    if (!Number.isInteger(number) || number < 1 || number > 4) continue;
    const old = merged.get(number) || {};
    const chooseRows = (incoming: unknown, prior: unknown) => {
      const nextRows = Array.isArray(incoming) ? incoming : [];
      const priorRows = Array.isArray(prior) ? prior : [];
      return nextRows.length >= priorRows.length ? nextRows : priorRows;
    };
    merged.set(number, {
      ...old,
      ...value,
      innings_number: number,
      batting: chooseRows(value?.batting, old.batting),
      bowling: chooseRows(value?.bowling, old.bowling),
      live_batting: Array.isArray(value?.live_batting) && value.live_batting.length
        ? value.live_batting : old.live_batting ?? (Array.isArray(value?.batting) ? value.batting.slice(0, 2) : []),
      live_bowling: Array.isArray(value?.live_bowling) && value.live_bowling.length
        ? value.live_bowling : old.live_bowling ?? (Array.isArray(value?.bowling) ? value.bowling.slice(0, 2) : []),
      fall_of_wickets: chooseRows(value?.fall_of_wickets, old.fall_of_wickets),
      extras_detail: value?.extras_detail ?? old.extras_detail ?? null,
      extras: value?.extras ?? old.extras ?? null,
    });
  }
  const innings = [...merged.values()].sort((a, b) => Number(a.innings_number) - Number(b.innings_number));
  const hasPlayerRows = innings.some((item) =>
    (Array.isArray(item.batting) && item.batting.length > 0) ||
    (Array.isArray(item.bowling) && item.bowling.length > 0) ||
    (Array.isArray(item.live_batting) && item.live_batting.length > 0) ||
    (Array.isArray(item.live_bowling) && item.live_bowling.length > 0));
  const priorAvailable = previousSnapshot.scorecard_available === true ||
    previousSnapshot.scorecardAvailable === true || hasPlayerRows;
  const preserve = (incoming: unknown, previous: unknown) =>
    incoming !== null && incoming !== undefined && incoming !== '' ? incoming : previous ?? null;
  const scorecardAvailable = row.scorecard_available === true || priorAvailable || hasPlayerRows;
  return {
    ...row,
    // A transient 404/503 often normalizes to an empty score payload. Keep the
    // last known score values instead of replacing a useful snapshot with nulls.
    runs: preserve(row.runs, previousSnapshot.runs),
    wickets: preserve(row.wickets, previousSnapshot.wickets),
    overs: preserve(row.overs, previousSnapshot.overs),
    legal_balls: preserve(row.legal_balls, previousSnapshot.legal_balls ?? previousSnapshot.legalBalls),
    run_rate: preserve(row.run_rate, previousSnapshot.run_rate ?? previousSnapshot.runRate),
    target: preserve(row.target, previousSnapshot.target),
    current_innings: preserve(row.current_innings, previousSnapshot.current_innings ?? previousSnapshot.currentInnings),
    score_text: row.score_text && row.score_text !== 'Score not available'
      ? row.score_text : previousSnapshot.score_text ?? previousSnapshot.scoreText ?? row.score_text,
    batting_team: preserve(row.batting_team, previousSnapshot.batting_team ?? previousSnapshot.battingTeam),
    bowling_team: preserve(row.bowling_team, previousSnapshot.bowling_team ?? previousSnapshot.bowlingTeam),
    raw_payload: rawPayload,
    innings_scores: innings,
    scorecard_available: scorecardAvailable,
    scorecard_status: scorecardAvailable ? 'available' : row.scorecard_status,
    scorecard_message: scorecardAvailable ? null : row.scorecard_message,
  };
}
export function normalizeBlacff07LiveScore(fixture: Row, scorePayload: any): Row | null {
  const id = textValue(fixture?.id, fixture?.match_id);
  const teams = Array.isArray(fixture?.teams) ? fixture.teams : [];
  const title = textValue(fixture?.title, fixture?.name);
  const titleTeams = title.split(/\s+(?:vs\.?|v)\s+/i).map((part: string) => part.split(',')[0].trim()).filter(Boolean);
  const compactTitleTeams = titleTeamAliases(title);
  const teamA = resolveTeamAlias(textValue(fixture?.team_a, fixture?.teamA, teams[0], compactTitleTeams[0], titleTeams[0]));
  const teamB = resolveTeamAlias(textValue(fixture?.team_b, fixture?.teamB, teams[1], compactTitleTeams[1], titleTeams[1]));
  if (!id || !/^[A-Za-z0-9_-]{1,80}$/.test(id) || !teamA || !teamB || /^tbc$/i.test(teamA) || /^tbc$/i.test(teamB)) return null;
  const score = scoreFields(scorePayload);
  const scoreData = unwrap(scorePayload);
  const scoreStatus = normalizeProviderMatchStatus(scoreData?.status);
  const fixtureStatus = normalizeProviderMatchStatus(fixture?.status);
  const descriptiveStatus = normalizeProviderMatchStatus(textValue(fixture?.tournament, fixture?.series_name, fixture?.title));
  // Prefer the per-match score endpoint, then fixture status, then descriptive
  // provider labels such as "Only T20I - Preview". Never promote Preview to LIVE.
  let status = scoreStatus !== 'UNKNOWN' ? scoreStatus
    : fixtureStatus !== 'UNKNOWN' ? fixtureStatus
    : descriptiveStatus;
  const rawFormat = textValue(fixture?.match_format, fixture?.format).toUpperCase().replace(/\s+/g, '_') || 'UNKNOWN';
  const formatEvidence = String(fixture?.title || '') + ' ' + String(fixture?.tournament || '') + ' ' + String(fixture?.series_name || '');
  const providerTestMislabel = rawFormat === 'TEST' && /\bT20I\b|\bODI\b/i.test(formatEvidence);
  const format = providerTestMislabel ? (/\bT20I\b/i.test(formatEvidence) ? 'T20' : 'ODI') : rawFormat;
  // The provider's top-level batting/bowling fields can lag behind the innings
  // array at an innings transition. Prefer the innings matching current_innings,
  // then derive the bowling side from the two fixture teams to prevent same-team UI.
  const inningsScores = (score.innings_scores || []).map((innings: Row) => {
    const inningsBatting = textValue(innings.batting_team);
    const opponent = inningsBatting && inningsBatting.toLowerCase() === teamA.toLowerCase() ? teamB
      : inningsBatting && inningsBatting.toLowerCase() === teamB.toLowerCase() ? teamA : null;
    const suppliedBowling = textValue(innings.bowling_team);
    return {
      ...innings,
      bowling_team: suppliedBowling && suppliedBowling.toLowerCase() !== inningsBatting.toLowerCase()
        ? suppliedBowling : opponent,
    };
  });
  const providerResult = textValue(scoreData?.result, scoreData?.match_result, scoreData?.result_text, fixture?.result);
  if (status === 'LIVE' && isCompletedByProviderInnings(inningsScores, score.current_innings, format, providerResult)) {
    status = 'COMPLETED';
  }
  const activeInnings = inningsScores.find((item: Row) => Number(item.innings_number) === Number(score.current_innings))
    || inningsScores[inningsScores.length - 1];
  const battingTeam = textValue(activeInnings?.batting_team, score.batting_team) || null;
  const derivedOpponent = battingTeam && battingTeam.toLowerCase() === teamA.toLowerCase() ? teamB
    : battingTeam && battingTeam.toLowerCase() === teamB.toLowerCase() ? teamA : null;
  const providerBowling = textValue(activeInnings?.bowling_team, score.bowling_team);
  const bowlingTeam = providerBowling && providerBowling.toLowerCase() !== battingTeam?.toLowerCase()
    ? providerBowling : derivedOpponent;
  return {
    external_match_id: id, source_name: SOURCE_NAME, source_url: SOURCE_URL,
    tournament: textValue(fixture?.tournament, fixture?.series_name, fixture?.competition, fixture?.series, fixture?.title),
    format, team_a: teamA, team_b: teamB,
    match_date: /^\d{4}-\d{2}-\d{2}$/.test(String(fixture?.match_date ?? '')) ? fixture.match_date : null,
    venue: textValue(fixture?.venue) || null, status, ...score,
    innings_scores: inningsScores,
    batting_team: battingTeam,
    bowling_team: bowlingTeam,
    raw_payload: {
      fixture,
      score: scorePayload,
      predictions: {
        match_format: format,
        win_probability: (typeof scoreData?.win_probability === 'number' || (scoreData?.win_probability && typeof scoreData.win_probability === 'object')) ? scoreData.win_probability : null,
        ball_by_ball: Array.isArray(scoreData?.ball_by_ball) ? scoreData.ball_by_ball : [],
        probability_timeline: Array.isArray(scoreData?.probability_timeline) ? scoreData.probability_timeline : [],
      },
    },
  };
}

function canonicalProviderMatchFormat(value: unknown): string {
  const raw = String(value || 'UNKNOWN').toUpperCase().replace(/\s+/g, '_');
  if (/TEST|FIRST_CLASS|FOUR_DAY/.test(raw)) return 'TEST';
  if (/ODI|LIST_A|ONE_DAY/.test(raw)) return 'ODI';
  if (/T20|TWENTY20/.test(raw)) return 'T20';
  if (/LEAGUE|DOMESTIC/.test(raw)) return 'LEAGUE';
  return raw.replace(/[^A-Z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'UNKNOWN';
}

export function providerCanonicalMatchMetadata(row: Row): Row {
  const patch: Row = {};
  const teamA = textValue(row?.team_a);
  const teamB = textValue(row?.team_b);
  if (teamA && teamB && teamA.toLowerCase() !== teamB.toLowerCase()
    && !/^tbc$/i.test(teamA) && !/^tbc$/i.test(teamB)) {
    patch.team_a = teamA;
    patch.team_b = teamB;
  }
  const format = normalizeCricketFeedFormat(row?.format, row?.tournament) || canonicalProviderMatchFormat(row?.format);
  if (format !== 'UNKNOWN') {
    patch.format = format;
    patch.overs_limit = cricketFormatOversLimit(format, row?.tournament);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(row?.match_date || ''))) patch.match_date = row.match_date;
  const venue = textValue(row?.venue);
  if (venue && !/^(?:to be confirmed|tbc|unknown)$/i.test(venue)) patch.venue = venue;
  return patch;
}

export interface CricketLiveScoreFanoutSinks {
  broadcast: (rows: Row[]) => number | Promise<number>;
}

/**
 * Reject delayed provider deliveries before they can replace the transient score
 * snapshot or reach WebSocket clients. Prefer provider sequence/timestamps when
 * present; otherwise use cricket's monotonic innings/ball/score progression.
 */
export function isStaleProviderScoreUpdate(incoming: Row, previous: Row | undefined): boolean {
  if (!previous) return false;
  const unwrapSource = (value: any): Row => {
    const data = value?.data ?? value;
    return data?.match && typeof data.match === 'object' ? data.match : data || {};
  };
  const nextSource = unwrapSource(incoming?.raw_payload?.score);
  const oldSource = unwrapSource(previous?.raw_payload?.score);
  const readInteger = (...values: unknown[]): number => {
    for (const value of values) {
      if (value === null || value === undefined || value === '') continue;
      const parsed = Number(value);
      if (Number.isSafeInteger(parsed) && parsed >= 0) return parsed;
    }
    return Number.NaN;
  };
  const readSequence = (source: Row): number =>
    readInteger(source?.event_sequence, source?.sequence, source?.revision, source?.version);
  const nextSequence = readSequence(nextSource);
  const oldSequence = readSequence(oldSource);
  if (Number.isFinite(nextSequence) && Number.isFinite(oldSequence)) return nextSequence <= oldSequence;

  const readTimestamp = (source: Row, fallback: unknown): number => {
    const value = source?.source_updated_at ?? source?.updated_at ?? source?.last_updated
      ?? source?.captured_at ?? source?.timestamp ?? source?.updatedAt ?? fallback;
    const parsed = Date.parse(String(value ?? ''));
    return Number.isFinite(parsed) ? parsed : Number.NaN;
  };
  const nextTimestamp = readTimestamp(nextSource, incoming?.source_updated_at);
  const oldTimestamp = readTimestamp(oldSource, previous?.sourceUpdatedAt);
  if (Number.isFinite(nextTimestamp) && Number.isFinite(oldTimestamp)) return nextTimestamp <= oldTimestamp;

  const oldStatus = String(previous?.status ?? '').toUpperCase();
  const nextStatus = String(incoming?.status ?? '').toUpperCase();
  if (['COMPLETED', 'CANCELLED', 'ABANDONED'].includes(oldStatus)
      && !['COMPLETED', 'CANCELLED', 'ABANDONED'].includes(nextStatus)) return true;

  const nextInnings = readInteger(incoming?.current_innings, incoming?.currentInnings);
  const oldInnings = readInteger(previous?.currentInnings, previous?.current_innings);
  if (Number.isFinite(nextInnings) && Number.isFinite(oldInnings) && nextInnings < oldInnings) return true;
  if (Number.isFinite(nextInnings) && Number.isFinite(oldInnings) && nextInnings > oldInnings) return false;

  const nextBalls = readInteger(incoming?.legal_balls, incoming?.legalBalls);
  const oldBalls = readInteger(previous?.legalBalls, previous?.legal_balls);
  if (Number.isFinite(nextBalls) && Number.isFinite(oldBalls) && nextBalls < oldBalls) return true;
  if (Number.isFinite(nextBalls) && Number.isFinite(oldBalls) && nextBalls > oldBalls) return false;

  const nextRuns = readInteger(incoming?.runs);
  const oldRuns = readInteger(previous?.runs);
  const nextWickets = readInteger(incoming?.wickets);
  const oldWickets = readInteger(previous?.wickets);
  if (Number.isFinite(nextRuns) && Number.isFinite(oldRuns) && nextRuns < oldRuns) return true;
  if (Number.isFinite(nextWickets) && Number.isFinite(oldWickets) && nextWickets < oldWickets) return true;
  return false;
}

function inferCompactScoreInnings(incoming: Row, previous: Row | undefined): Row {
  const supplied = Number(incoming?.current_innings ?? incoming?.currentInnings);
  if (Number.isInteger(supplied) && supplied >= 1 && supplied <= 4) return incoming;
  const previousInningsValue = Number(previous?.currentInnings ?? previous?.current_innings);
  const previousInnings = Number.isInteger(previousInningsValue) && previousInningsValue >= 1 && previousInningsValue <= 4
    ? previousInningsValue : 1;
  if (!previous) return { ...incoming, current_innings: previousInnings };
  const nextBalls = Number(incoming?.legal_balls);
  const oldBalls = Number(previous?.legalBalls ?? previous?.legal_balls);
  const nextRuns = Number(incoming?.runs);
  const oldRuns = Number(previous?.runs);
  const nextWickets = Number(incoming?.wickets);
  const oldWickets = Number(previous?.wickets);
  const scoreReset = Number.isInteger(nextBalls) && Number.isInteger(oldBalls) && nextBalls < oldBalls
    && ((Number.isInteger(nextRuns) && Number.isInteger(oldRuns) && nextRuns < oldRuns
      && Number.isInteger(nextWickets) && Number.isInteger(oldWickets) && nextWickets <= oldWickets)
      || oldWickets >= 10);
  return { ...incoming, current_innings: scoreReset ? Math.min(4, previousInnings + 1) : previousInnings };
}

let cricketScoreFanoutQueue: Promise<void> = Promise.resolve();

/** Scores are transient only: cache in memory/Redis and broadcast, never write score rows to Supabase. */
export async function fanOutCricketLiveScores(
  rows: Row[], sinks: CricketLiveScoreFanoutSinks = { broadcast: broadcastCricketLiveScores },
): Promise<{ uiClientsReached: number; playerMatchesUpdated: number; failures: string[]; staleIgnored?: boolean }> {
  // Serialize the freshness check, cache mutation and broadcast within this
  // backend process so two concurrent webhook deliveries cannot pass the
  // same old snapshot and then broadcast out of order.
  const previousQueue = cricketScoreFanoutQueue;
  let releaseQueue!: () => void;
  cricketScoreFanoutQueue = new Promise<void>((resolve) => { releaseQueue = resolve; });
  await previousQueue.catch(() => undefined);
  try {
    const previousSnapshots = await getCricketLiveScoreSnapshot().catch(() => []);
    const acceptedRows = rows.flatMap((row) => {
      const previous = previousSnapshots.find((item: any) =>
        String(item.matchId ?? item.external_match_id ?? '') === String(row.external_match_id));
      const withInnings = inferCompactScoreInnings(row, previous);
      if (isStaleProviderScoreUpdate(withInnings, previous)) return [];
      return [mergeProviderScorecardDetails(withInnings, previous)];
    });
    if (!acceptedRows.length) {
      return { uiClientsReached: 0, playerMatchesUpdated: 0, failures: [], staleIgnored: rows.length > 0 };
    }
    try {
      await setCricketLiveScoreSnapshot(acceptedRows.map((row) => ({
        matchId: String(row.external_match_id), teamA: row.team_a || null, teamB: row.team_b || null,
        tournament: row.tournament || null, venue: row.venue || null, matchDate: row.match_date || null,
        sourceUrl: row.source_url || SOURCE_URL, sourceName: SOURCE_NAME,
        status: String(row.status || 'UNKNOWN').toUpperCase(), runs: Number.isInteger(row.runs) ? row.runs : null,
        wickets: Number.isInteger(row.wickets) ? row.wickets : null, overs: row.overs == null ? null : String(row.overs),
        legalBalls: Number.isInteger(row.legal_balls) ? row.legal_balls : null,
        runRate: Number.isFinite(Number(row.run_rate)) ? Number(row.run_rate) : null,
        wicketRate: row.wicket_rate !== null && row.wicket_rate !== undefined && Number.isFinite(Number(row.wicket_rate)) ? Number(row.wicket_rate) : null,
        strikeRate: row.strike_rate !== null && row.strike_rate !== undefined && Number.isFinite(Number(row.strike_rate)) ? Number(row.strike_rate) : null,
        target: Number.isInteger(row.target) ? row.target : null,
        currentInnings: Number.isInteger(row.current_innings) ? row.current_innings : null,
        inningsScores: Array.isArray(row.innings_scores) ? row.innings_scores : [],
        scorecard: Array.isArray(row.innings_scores) ? row.innings_scores : [], raw_payload: row.raw_payload || null,
        scoreText: row.score_text || null, battingTeam: row.batting_team || null, bowlingTeam: row.bowling_team || null,
        scorecardAvailable: row.scorecard_available === true, scorecardMessage: row.scorecard_message || null,
        matchFormat: row.format || null, winProbability: row.raw_payload?.predictions?.win_probability ?? null,
        ballByBall: Array.isArray(row.raw_payload?.predictions?.ball_by_ball) ? row.raw_payload.predictions.ball_by_ball : [],
        probabilityTimeline: Array.isArray(row.raw_payload?.predictions?.probability_timeline) ? row.raw_payload.predictions.probability_timeline : [],
        updatedAt: row.last_synced_at || new Date().toISOString(),
      })));
    } catch (error) {
      return { uiClientsReached: 0, playerMatchesUpdated: 0, failures: ['score_cache:' + (error instanceof Error ? error.message : String(error))] };
    }
    try {
      return { uiClientsReached: Number(await sinks.broadcast(acceptedRows)) || 0, playerMatchesUpdated: 0, failures: [] };
    } catch (error) {
      return { uiClientsReached: 0, playerMatchesUpdated: 0, failures: ['ui_broadcast:' + (error instanceof Error ? error.message : String(error))] };
    }
  } finally {
    releaseQueue();
  }
}

/**
 * Reconcile every active Provider score row against Supabase, not just the
 * process-local cache. This also works after a server restart and detects DB
 * live rows that disappeared from the current provider snapshot.
 */
export function hasProviderScoreEvidence(scorePayload: any): boolean {
  const scoreData = unwrap(scorePayload);
  // A terminal result is authoritative evidence; LIVE/UNKNOWN status alone is
  // not. The score endpoint can return only a status envelope while the score
  // card is temporarily unavailable, and that must not resolve a DB-only row.
  const status = normalizeProviderMatchStatus(scoreData?.status);
  if (status === 'COMPLETED' || status === 'CANCELLED') return true;

  const current = scoreData?.current_score ?? scoreData?.score?.current_score ?? null;
  if (typeof current === 'string' && /\b\d{1,4}\s*[\/-]\s*\d{1,2}\b/.test(current)) return true;
  if (current && typeof current === 'object') {
    const runs = Number(current.runs);
    const wickets = Number(current.wickets);
    if (Number.isInteger(runs) && runs >= 0 && Number.isInteger(wickets) && wickets >= 0 && wickets <= 10) return true;
  }

  const directRunsValue = scoreData?.runs ?? scoreData?.total_runs;
  const directWicketsValue = scoreData?.wickets ?? scoreData?.total_wickets;
  const directRuns = directRunsValue === null || directRunsValue === undefined || directRunsValue === '' ? Number.NaN : Number(directRunsValue);
  const directWickets = directWicketsValue === null || directWicketsValue === undefined || directWicketsValue === '' ? Number.NaN : Number(directWicketsValue);
  if (Number.isInteger(directRuns) && directRuns >= 0 && Number.isInteger(directWickets) && directWickets >= 0 && directWickets <= 10) return true;

  const innings = Array.isArray(scoreData?.innings) ? scoreData.innings
    : Array.isArray(scoreData?.innings_scores) ? scoreData.innings_scores : [];
  return innings.some((item: any) => {
    const runs = Number(item?.runs ?? item?.total_runs);
    const wickets = Number(item?.wickets);
    return Number.isInteger(runs) && runs >= 0 && Number.isInteger(wickets) && wickets >= 0 && wickets <= 10;
  });
}
/** Only actionable drift should trigger another provider-wide live sync. Staleness is
 * reported separately: a cached row can age out when no matches are live, and
 * repeatedly polling the full feed cannot refresh a match that has left it.
 */
export function shouldRequestProviderSync(counts: {
  missing: number; mismatched: number; databaseOnly: number;
}): boolean {
  return counts.missing + counts.mismatched + counts.databaseOnly > 0;
}

