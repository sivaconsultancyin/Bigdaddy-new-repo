import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasProviderLiveScoreEvidence, isScheduledFixtureDueForProviderPoll, isScheduledFixtureVisibleDuringStartGrace, scheduledFixtureStartAt } from './scheduled-match-poller';
const fixture = { match_date: '2026-12-22', start_time: '18:30:00', time_zone: 'Asia/Kolkata' };
const start = Date.parse('2026-12-22T18:30:00+05:30');
test('converts provider IST date/time into an absolute timestamp', () => assert.equal(scheduledFixtureStartAt(fixture), start));
test('polls shortly before start and through delayed provider start', () => {
  assert.equal(isScheduledFixtureDueForProviderPoll(fixture, start - 5 * 60_000), true);
  assert.equal(isScheduledFixtureDueForProviderPoll(fixture, start + 5 * 60_000), true);
  assert.equal(isScheduledFixtureDueForProviderPoll(fixture, start - 20 * 60_000), false);
  assert.equal(isScheduledFixtureDueForProviderPoll(fixture, start + 7 * 60 * 60_000), false);
});
test('keeps scheduled card visible during provider-start grace period', () => {
  assert.equal(isScheduledFixtureVisibleDuringStartGrace(fixture, start + 30 * 60_000), true);
  assert.equal(isScheduledFixtureVisibleDuringStartGrace(fixture, start + 7 * 60 * 60_000), false);
});
test('converts local fixture times in international IANA time zones', () => {
  assert.equal(
    scheduledFixtureStartAt({ match_date: '2026-12-22', start_time: '18:30:00', time_zone: 'Europe/London' }),
    Date.parse('2026-12-22T18:30:00Z'),
  );
  assert.equal(
    scheduledFixtureStartAt({ match_date: '2026-07-22', start_time: '18:30:00', time_zone: 'Europe/London' }),
    Date.parse('2026-07-22T17:30:00Z'),
  );
});
test('rejects missing/invalid times, calendar dates, and unknown zones', () => {
  assert.equal(scheduledFixtureStartAt({ match_date: '2026-12-22', start_time: null }), null);
  assert.equal(scheduledFixtureStartAt({ match_date: '2026-12-22', start_time: '25:99:00' }), null);
  assert.equal(scheduledFixtureStartAt({ match_date: '2026-02-30', start_time: '18:30:00' }), null);
  assert.equal(scheduledFixtureStartAt({ ...fixture, time_zone: 'Unknown/Zone' }), null);
});
test('provider LIVE status is enough before the first ball', () => assert.equal(hasProviderLiveScoreEvidence({ status: 'LIVE', runs: 0, wickets: 0, legal_balls: 0 }), true));
test('score progress is evidence while provider status is UNKNOWN', () => {
  assert.equal(hasProviderLiveScoreEvidence({ status: 'UNKNOWN', runs: 12, wickets: 0, legal_balls: 9 }), true);
  assert.equal(hasProviderLiveScoreEvidence({ status: 'UNKNOWN', score_text: '12/0 (1.3 Ov)' }), true);
});
test('countdown or empty provider payload never promotes a match to LIVE', () => {
  assert.equal(hasProviderLiveScoreEvidence({ status: 'SCHEDULED', runs: 0, wickets: 0, legal_balls: 0, overs: '0.0', score_text: '0/0 (0.0 Ov)' }), false);
  assert.equal(hasProviderLiveScoreEvidence({ status: 'UNKNOWN' }), false);
});

test('accepts Cricbuzz natural-language final result status without requiring score fields', () => {
  assert.equal(hasProviderLiveScoreEvidence({ status: 'India won by 5 wickets' }), true);
  assert.equal(hasProviderLiveScoreEvidence({ status: 'Match tied' }), true);
  assert.equal(hasProviderLiveScoreEvidence({ status: 'No Result' }), true);
});
