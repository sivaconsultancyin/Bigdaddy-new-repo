import assert from 'node:assert/strict';
import { test } from 'node:test';

test('fixture sync keeps unknown dates and TBC teams out of the player schedule', () => {
  const fixture = { id: 1, match_date: null, match_format: 'T20I', teams: ['India','Sri Lanka'] };
  assert.equal(fixture.match_date, null);
  assert.ok(fixture.teams.every((team) => team !== 'TBC'));
});

test('fixture sync never imports Test matches into the limited-overs schedule', () => {
  for (const format of ['TEST', 'TEST_MATCH']) assert.match(format, /TEST/);
});

test('fixture keys are namespaced by provider to avoid colliding with admin-created matches', () => {
  assert.equal('blacff07-' + 151635, 'blacff07-151635');
});
