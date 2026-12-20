import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeBlacff07Fixture, staleBlacff07FixtureKeys } from './blacff07-fixture-sync';

test('normalizes valid ODI and preserves women team names', () => {
  const fixture = normalizeBlacff07Fixture({
    id: 169760, match_date: '2026-12-19', match_format: 'ODI',
    teams: ['South Africa Women', 'India Women'], title: 'South Africa Women vs India Women, ODI',
    status: 'Upcoming', start_time: '2:00 PM LOCAL, 8:30 AM GMT, 2:00 PM IST',
  });
  assert.ok(fixture);
  assert.equal(fixture.fixture_key, 'blacff07-169760');
  assert.equal(fixture.format, 'ODI');
  assert.equal(fixture.category, 'WOMENS');
  assert.equal(fixture.team_a, 'South Africa Women');
  assert.equal(fixture.start_time, '14:00:00');
  assert.equal(fixture.status, 'SCHEDULED');
});

test('imports Test matches and still rejects missing dates or unresolved teams', () => {
  const base = { id: 1, match_date: '2026-12-19', teams: ['India', 'Sri Lanka'], status: 'Upcoming' };
  assert.equal(normalizeBlacff07Fixture({ ...base, match_format: 'TEST' })?.format, 'TEST');
  assert.equal(normalizeBlacff07Fixture({ ...base, match_format: 'ODI', match_date: null }), null);
  assert.equal(normalizeBlacff07Fixture({ ...base, match_format: 'ODI', teams: ['TBC', 'TBC'] }), null);
});

test('maps league/domestic provider formats to the explicit LEAGUE fixture type', () => {
  const fixture = normalizeBlacff07Fixture({
    id: 167467, match_date: '2026-12-19', match_format: 'League-Domestic',
    teams: ['Sydney Thunder', 'Sydney Sixers'], title: 'Sydney Thunder vs Sydney Sixers, BBL',
  });
  assert.equal(fixture?.format, 'LEAGUE');
  assert.equal(fixture?.category, 'LEAGUE');
});

test('preserves provider-supplied unfamiliar formats and skips missing format metadata', () => {
  const fixture = normalizeBlacff07Fixture({
    id: 2, match_date: '2026-12-19', match_format: 'Hundred-Ball', teams: ['A', 'B'],
  });
  assert.equal(fixture?.format, 'HUNDRED_BALL');
  assert.equal(normalizeBlacff07Fixture({
    id: 3, match_date: '2026-12-19', match_format: null, teams: ['A', 'B'],
  }), null);
});


test('recovers missing fixture team array from a clear provider title', () => {
  const fixture = normalizeBlacff07Fixture({
    id: 151635, match_date: '2026-12-19', match_format: 'ODI', teams: [],
    title: 'India vs Sri Lanka, 3rd ODI, Sri Lanka tour of India, 2026', status: 'Upcoming',
  });
  assert.ok(fixture);
  assert.equal(fixture.team_a, 'India');
  assert.equal(fixture.team_b, 'Sri Lanka');
});

test('provider snapshot reconciliation removes stale API fixtures but leaves unrelated keys alone', () => {
  assert.deepEqual(
    staleBlacff07FixtureKeys(['blacff07-1', 'blacff07-2', 'manual-3'], ['blacff07-1']),
    ['blacff07-2'],
  );
  assert.deepEqual(staleBlacff07FixtureKeys(['blacff07-1'], []), ['blacff07-1']);
});


test('preserves the exact provider match ID for BigDaddy match identity', () => {
  const fixture = normalizeBlacff07Fixture({
    id: 148030, match_date: '2026-12-19', match_format: 'TEST',
    teams: ['England', 'South Africa'], title: 'England vs South Africa, Test',
  });
  assert.ok(fixture);
  assert.equal(fixture.fixture_key, 'blacff07-148030');
  assert.equal(fixture.fixture_key.slice('blacff07-'.length), '148030');
});
