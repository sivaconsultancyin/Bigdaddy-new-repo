import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveCricketExchangeMarketConfig, effectivePlayerCricketStatus, isCompletedByProviderInnings, isProviderScoreLive, normalizeProviderMatchStatus, preserveTerminalProviderMatchStatus, shouldIgnoreStaleProviderMatchUpdate } from './provider-live-status';

const now = Date.parse('2026-12-20T15:30:00.000Z');

test('does not expose a canonical LIVE match without a current Provider snapshot', () => {
  assert.equal(effectivePlayerCricketStatus('LIVE', null, false), 'UNKNOWN');
  assert.equal(effectivePlayerCricketStatus('LIVE', 'UNKNOWN', true), 'UNKNOWN');
  assert.equal(effectivePlayerCricketStatus('LIVE', 'SCHEDULED', true), 'UNKNOWN');
  assert.equal(effectivePlayerCricketStatus('LIVE', 'LIVE', true), 'LIVE');
  assert.equal(effectivePlayerCricketStatus('LIVE', 'INNINGS_BREAK', true), 'INNINGS_BREAK');
  assert.equal(effectivePlayerCricketStatus('COMPLETED', 'LIVE', true), 'COMPLETED');
});

test('maps provider preview and upcoming labels to scheduled', () => {
  for (const value of ['Preview', 'Upcoming', 'Upcoming Match', 'Scheduled', 'Not Started', 'Fixture', 'Only T20I - Preview', 'Final - Preview']) {
    assert.equal(normalizeProviderMatchStatus(value), 'SCHEDULED', value);
  }
});

test('maps explicit provider live and terminal labels', () => {
  assert.equal(normalizeProviderMatchStatus('Live'), 'LIVE');
  assert.equal(normalizeProviderMatchStatus('In Progress'), 'LIVE');
  assert.equal(normalizeProviderMatchStatus('Innings Break'), 'LIVE');
  assert.equal(normalizeProviderMatchStatus('Toss'), 'LIVE');
  assert.equal(normalizeProviderMatchStatus('Toss Done'), 'LIVE');
  assert.equal(normalizeProviderMatchStatus('Toss Result'), 'LIVE');
  assert.equal(normalizeProviderMatchStatus('Complete'), 'COMPLETED');
  assert.equal(normalizeProviderMatchStatus('Match Finished'), 'COMPLETED');
  assert.equal(normalizeProviderMatchStatus('Abandoned'), 'CANCELLED');
  assert.equal(normalizeProviderMatchStatus('Karnataka won by 6 wkts'), 'COMPLETED');
  assert.equal(normalizeProviderMatchStatus('India Women won by 8 runs'), 'COMPLETED');
  assert.equal(normalizeProviderMatchStatus('Match tied'), 'COMPLETED');
  assert.equal(normalizeProviderMatchStatus('Match drawn'), 'COMPLETED');
});

test('keeps fresh explicit provider live states live without requiring score evidence', () => {
  const fresh = '2026-12-20T15:29:00.000Z';
  assert.equal(isProviderScoreLive({ status: 'LIVE', last_synced_at: fresh }, now), true);
  assert.equal(isProviderScoreLive({ status: 'in progress', last_synced_at: fresh }, now), true);
  assert.equal(isProviderScoreLive({ status: 'INNINGS_BREAK', last_synced_at: fresh }, now), true);
  assert.equal(isProviderScoreLive({ status: 'Toss Result', last_synced_at: fresh }, now), true);
});

test('does not treat an old explicit LIVE label as a current live match', () => {
  assert.equal(isProviderScoreLive({ status: 'LIVE', last_synced_at: '2026-12-20T15:25:00.000Z' }, now), false);
  assert.equal(isProviderScoreLive({ status: 'IN_PROGRESS', last_synced_at: '2026-12-20T15:25:00.000Z' }, now), false);
  assert.equal(isProviderScoreLive({ status: 'LIVE' }, now), false);
});

test('promotes UNKNOWN provider status when a fresh score is present', () => {
  assert.equal(isProviderScoreLive({
    status: 'UNKNOWN', runs: 17, wickets: 2, legal_balls: 18,
    last_synced_at: '2026-12-20T15:29:00.000Z',
  }, now), true);
  assert.equal(isProviderScoreLive({
    status: 'UNKNOWN', score_text: '57/0 (3.5 Ov)',
    last_synced_at: '2026-12-20T15:29:00.000Z',
  }, now), true);
  assert.equal(isProviderScoreLive({
    status: 'UNKNOWN', score_text: '0/0',
    last_synced_at: '2026-12-20T15:29:00.000Z',
  }, now), true);
});

test('does not promote stale, scoreless, scheduled, or terminal rows to live', () => {
  assert.equal(isProviderScoreLive({
    status: 'UNKNOWN', runs: 57, wickets: 2, legal_balls: 18,
    last_synced_at: '2026-12-20T15:25:00.000Z',
  }, now), false);
  assert.equal(isProviderScoreLive({
    status: 'UNKNOWN', runs: 57, last_synced_at: '2026-12-20T14:00:00.000Z',
  }, now), false);
  assert.equal(isProviderScoreLive({
    status: 'UNKNOWN', runs: 0, wickets: 0, legal_balls: 0,
    last_synced_at: '2026-12-20T15:29:00.000Z',
  }, now), false);
  assert.equal(isProviderScoreLive({
    status: 'Preview', runs: 57, last_synced_at: '2026-12-20T15:29:00.000Z',
  }, now), false);
  assert.equal(isProviderScoreLive({
    status: 'COMPLETED', runs: 57, last_synced_at: '2026-12-20T15:29:00.000Z',
  }, now), false);
});


test('does not regress a completed player match when a stale live poll arrives', () => {
  for (const stale of ['LIVE', 'IN_PROGRESS', 'SCHEDULED', 'UNKNOWN', '']) {
    assert.equal(preserveTerminalProviderMatchStatus('COMPLETED', stale), 'COMPLETED', stale);
  }
});

test('keeps abandoned and cancelled matches terminal against stale live polls', () => {
  assert.equal(preserveTerminalProviderMatchStatus('ABANDONED', 'LIVE'), 'ABANDONED');
  assert.equal(preserveTerminalProviderMatchStatus('CANCELLED', 'SCHEDULED'), 'CANCELLED');
});

test('allows a live match to transition to a provider terminal result', () => {
  assert.equal(preserveTerminalProviderMatchStatus('LIVE', 'COMPLETED'), 'COMPLETED');
  assert.equal(preserveTerminalProviderMatchStatus('LIVE', 'CANCELLED'), 'CANCELLED');
});


test('ignores stale non-terminal provider updates for terminal matches', () => {
  for (const stale of ['LIVE', 'IN_PROGRESS', 'SCHEDULED', 'UNKNOWN', '']) {
    assert.equal(shouldIgnoreStaleProviderMatchUpdate('COMPLETED', stale), true, stale);
  }
  assert.equal(shouldIgnoreStaleProviderMatchUpdate('ABANDONED', 'LIVE'), true);
  assert.equal(shouldIgnoreStaleProviderMatchUpdate('LIVE', 'COMPLETED'), false);
  assert.equal(shouldIgnoreStaleProviderMatchUpdate('COMPLETED', 'COMPLETED'), false);
});


test('recognizes completed limited-overs innings even when the top-level provider status is stale LIVE', () => {
  const innings = [
    { innings_number: 1, completed: true, runs: 149, wickets: 10 },
    { innings_number: 2, completed: true, runs: 152, wickets: 5 },
  ];
  assert.equal(isCompletedByProviderInnings(innings, 2, 'T20', null), true);
  assert.equal(isCompletedByProviderInnings(innings, 2, 'ODI', null), true);
  assert.equal(isCompletedByProviderInnings(innings, 3, 'Test', null), false);
  assert.equal(isCompletedByProviderInnings([{ completed: true }, { completed: false }], 2, 'T20', null), false);
  assert.equal(isCompletedByProviderInnings([], 2, 'T20', 'Team won by 5 wickets'), true);
});


test('opens scheduled exchange markets when Admin enables betting', () => {
  const now = Date.parse('2026-12-26T12:00:00.000Z');
  assert.deepEqual(resolveCricketExchangeMarketConfig(true, 'SCHEDULED', null, now),
    { enabled: true, status: 'OPEN', liveScoreFresh: false });
});

test('sets live exchange markets to IN_PLAY when the score feed is fresh', () => {
  const now = Date.parse('2026-12-26T12:00:00.000Z');
  assert.deepEqual(resolveCricketExchangeMarketConfig(true, 'LIVE', new Date(now - 5_000).toISOString(), now),
    { enabled: true, status: 'IN_PLAY', liveScoreFresh: true });
});

test('keeps live exchange betting suspended when the score feed is stale', () => {
  const now = Date.parse('2026-12-26T12:00:00.000Z');
  assert.deepEqual(resolveCricketExchangeMarketConfig(true, 'LIVE', new Date(now - 60_000).toISOString(), now),
    { enabled: false, status: 'SUSPENDED', liveScoreFresh: false });
});

test('suspends exchange markets when Admin closes betting or match is terminal', () => {
  const now = Date.parse('2026-12-26T12:00:00.000Z');
  assert.equal(resolveCricketExchangeMarketConfig(false, 'SCHEDULED', null, now).status, 'SUSPENDED');
  assert.equal(resolveCricketExchangeMarketConfig(true, 'COMPLETED', null, now).enabled, false);
});
