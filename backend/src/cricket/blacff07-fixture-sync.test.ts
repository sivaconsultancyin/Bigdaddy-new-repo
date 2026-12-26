import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isTestCricketMatch, normalizeBlacff07Fixture, staleBlacff07FixtureKeys, toCanonicalPlayerMatch } from './blacff07-fixture-sync';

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

test('maps provider Preview and Upcoming Match labels to SCHEDULED', () => {
  const base = { id: 185805, match_date: '2026-12-22', match_format: 'T20I', teams: ['Thailand', 'Philippines'] };
  assert.equal(normalizeBlacff07Fixture({ ...base, status: 'Preview' })?.status, 'SCHEDULED');
  assert.equal(normalizeBlacff07Fixture({ ...base, status: 'Upcoming Match' })?.status, 'SCHEDULED');
  assert.equal(normalizeBlacff07Fixture({ ...base, status: 'Live' })?.status, 'LIVE');
  assert.equal(normalizeBlacff07Fixture({ ...base, status: 'Complete' })?.status, 'COMPLETED');
});

test('recognizes Test formats for inclusion while retaining strict fixture validation', () => {
  const base = { id: 1, match_date: '2026-12-19', teams: ['India', 'Sri Lanka'], status: 'Upcoming' };
  assert.equal(normalizeBlacff07Fixture({ ...base, match_format: 'TEST' })?.format, 'TEST');
  assert.equal(isTestCricketMatch('TEST'), true);
  assert.equal(isTestCricketMatch('First-Class'), true);
  assert.equal(isTestCricketMatch('Four-Day'), true);
  assert.equal(isTestCricketMatch('T20I', 'Big Bash League'), false);
  const softball = normalizeBlacff07Fixture({ ...base, id: 4, match_format: 'Softball', tournament: 'Softball League' });
  assert.equal(softball?.format, 'SOFTBALL');
  const softballT20Label = normalizeBlacff07Fixture({ ...base, id: 5, match_format: 'T20', tournament: 'Softball League' });
  assert.equal(softballT20Label?.format, 'SOFTBALL');
  const softballTournamentOnly = normalizeBlacff07Fixture({ ...base, id: 6, match_format: '', tournament: 'Softball League' });
  assert.equal(softballTournamentOnly?.format, 'SOFTBALL');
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

test('preserves provider-supplied unfamiliar formats and retains missing format metadata', () => {
  const fixture = normalizeBlacff07Fixture({
    id: 2, match_date: '2026-12-19', match_format: 'Hundred-Ball', teams: ['A', 'B'],
  });
  assert.equal(fixture?.format, 'HUNDRED_BALL');
  assert.equal(normalizeBlacff07Fixture({
    id: 3, match_date: '2026-12-19', match_format: null, teams: ['A', 'B'],
  })?.format, 'UNKNOWN');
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


test('normalizes alternate provider timestamp, ISO start time, and nested venue metadata', () => {
  const timestamp = Date.UTC(2026, 11, 21, 12, 30);
  const fixture = normalizeBlacff07Fixture({
    id: 166013,
    matchStartTimestamp: timestamp,
    match_format: 'T20',
    teams: ['Thailand', 'Philippines'],
    venueInfo: { ground: 'Terdthai Cricket Ground', city: 'Bangkok' },
  });
  assert.ok(fixture);
  assert.equal(fixture.match_date, '2026-12-21');
  assert.equal(fixture.start_time, '18:00:00');
  assert.equal(fixture.venue, 'Terdthai Cricket Ground');
});

test('parses ISO start time and alternate venue-name fields', () => {
  const fixture = normalizeBlacff07Fixture({
    id: 166014,
    date: '2026-12-21',
    startTime: '2026-12-21T08:30:00Z',
    match_format: 'T20',
    teams: ['Thailand', 'Philippines'],
    venue_name: 'Bangkok Cricket Ground',
  });
  assert.ok(fixture);
  assert.equal(fixture.start_time, '14:00:00');
  assert.equal(fixture.venue, 'Bangkok Cricket Ground');
});

test('keeps missing provider time and venue unknown instead of fabricating values', () => {
  const fixture = normalizeBlacff07Fixture({
    id: 166015, match_date: '2026-12-21', match_format: 'T20',
    teams: ['Thailand', 'Philippines'],
  });
  assert.ok(fixture);
  assert.equal(fixture.start_time, null);
  assert.equal(fixture.venue, 'To be confirmed');
});

test('maps scheduled provider fixture into canonical cricket_matches row', () => {
  const fixture = normalizeBlacff07Fixture({
    id: 167467, match_date: '2026-12-24', match_format: 'T20I',
    teams: ['Sydney Thunder', 'Sydney Sixers'], title: 'Sydney Thunder vs Sydney Sixers',
    status: 'Upcoming', start_time: '7:30 PM IST',
  });
  assert.ok(fixture);
  const row = toCanonicalPlayerMatch(fixture);
  assert.ok(row);
  assert.equal(row.id, '167467');
  assert.equal(row.external_match_id, '167467');
  assert.equal(row.source_name, 'blacff07/cricket-api');
  assert.equal(row.format, 'T20');
  assert.equal(row.status, 'SCHEDULED');
  assert.equal(row.overs_limit, 20);
  assert.equal(row.team_a, 'Sydney Thunder');
  assert.equal(row.team_b, 'Sydney Sixers');
  assert.equal(row.created_by, 'system:cricket-provider');
});

test('canonical fixture mapping preserves terminal states and provider formats', () => {
  const base = {
    fixture_key: 'blacff07-148030', tournament: 'Test Series', format: 'TEST',
    team_a: 'England', team_b: 'South Africa', match_date: '2026-12-24',
    category: 'INTERNATIONAL', venue: 'Ground', time_zone: 'Asia/Kolkata',
  };
  assert.equal(toCanonicalPlayerMatch({ ...base, status: 'COMPLETED' })?.status, 'COMPLETED');
  assert.equal(toCanonicalPlayerMatch({ ...base, status: 'ABANDONED' })?.status, 'ABANDONED');
  assert.equal(toCanonicalPlayerMatch({ ...base, status: 'LIVE' })?.status, 'LIVE');
  assert.equal(toCanonicalPlayerMatch({ ...base, format: 'HUNDRED_BALL', status: 'SCHEDULED' })?.overs_limit, 0);
});

test('allows live and completed canonical provider matches when provider omits match date', () => {
  const base = {
    fixture_key: 'blacff07-179280', tournament: 'Live Series', format: 'T20',
    team_a: 'Team A', team_b: 'Team B', match_date: null,
  };
  assert.equal(toCanonicalPlayerMatch({ ...base, status: 'LIVE' })?.match_date, null);
  assert.equal(toCanonicalPlayerMatch({ ...base, status: 'COMPLETED' })?.status, 'COMPLETED');
  assert.equal(toCanonicalPlayerMatch({ ...base, status: 'SCHEDULED' }), null);
});

test('uses T20I fixture title to correct a Provider TEST format mislabel', () => {
  const fixture = normalizeBlacff07Fixture({
    id: 185805,
    match_date: '2026-12-23',
    match_format: 'TEST',
    teams: ['Thailand', 'Philippines'],
    title: 'Thailand vs Philippines, 2nd T20I - Live',
    tournament: 'Thailand vs Philippines, 2nd T20I - Live',
    status: 'Live',
  });
  assert.ok(fixture);
  assert.equal(fixture.format, 'T20');
  assert.equal(isTestCricketMatch('TEST', 'Thailand vs Philippines, 2nd T20I - Live'), false);
});
