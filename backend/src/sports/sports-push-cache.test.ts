import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  getCricketFixture,
  getCricketFixtures,
  resetSportsPushCacheForTests,
  upsertCricketFixtures,
} from './sports-push-cache';

test('Cricket fixtures are accepted into transient cache without persistence', () => {
  resetSportsPushCacheForTests();
  const accepted = upsertCricketFixtures([{
    id: 'cric-101',
    tournament: 'International Series',
    format: 'TEST',
    teamA: 'India',
    teamB: 'Australia',
    matchDate: '2026-12-30',
    startTime: '09:30',
    status: 'SCHEDULED',
  }]);
  assert.equal(accepted, 1);
  assert.equal(getCricketFixture('cric-101')?.fixture_key, 'blacff07-cric-101');
  assert.equal(getCricketFixtures().length, 1);
  assert.equal(upsertCricketFixtures([{ id: 'bad', teamA: 'India', teamB: 'India' }]), 0);
});

