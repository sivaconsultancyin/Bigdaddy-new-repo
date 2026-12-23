import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitCricketAdminFeed } from './cricket-admin-feed';

test('moves provider live matches out of Upcoming and into Live', () => {
  const result = splitCricketAdminFeed([
    { fixtureKey: 'upcoming-1', status: 'UPCOMING' },
    { fixtureKey: 'live-1', status: 'LIVE' },
    { fixtureKey: 'innings-break-1', status: 'INNINGS_BREAK' },
    { fixtureKey: 'completed-1', status: 'COMPLETED' },
  ]);
  assert.deepEqual(result.upcoming.map(item => item.fixtureKey), ['upcoming-1']);
  assert.deepEqual(result.live.map(item => item.fixtureKey), ['live-1', 'innings-break-1']);
  assert.deepEqual(result.completed.map(item => item.fixtureKey), ['completed-1']);
});

test('normalizes status casing and separators without treating terminal states as upcoming', () => {
  const result = splitCricketAdminFeed([
    { fixtureKey: 'live-2', status: 'in progress' },
    { fixtureKey: 'cancelled-1', status: 'CANCELLED' },
    { fixtureKey: 'abandoned-1', status: 'ABANDONED' },
    { fixtureKey: 'finished-1', status: 'finished' },
    { fixtureKey: 'no-result-1', status: 'NO_RESULT' },
  ]);
  assert.deepEqual(result.upcoming, []);
  assert.deepEqual(result.live.map(item => item.fixtureKey), ['live-2']);
  assert.deepEqual(result.completed.map(item => item.fixtureKey), ['finished-1']);
});
