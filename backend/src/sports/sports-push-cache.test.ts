import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  getCricketFixture,
  getCricketFixtures,
  getFootballMatch,
  getFootballMatches,
  getFootballMarket,
  resetSportsPushCacheForTests,
  setFootballMarket,
  upsertCricketFixtures,
  upsertFootballMatches,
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

test('Football provider pushes update the in-memory match and market snapshots', () => {
  resetSportsPushCacheForTests();
  const accepted = upsertFootballMatches([{
    id: 'football-101',
    teamA: 'Home FC',
    teamB: 'Away FC',
    matchDate: '2026-12-30',
    startTime: '20:00',
    status: 'LIVE',
    teamAScore: 1,
    teamBScore: 0,
    market: { back_odds_a: 1.8, lay_odds_a: 1.9 },
  }]);
  assert.equal(accepted, 1);
  assert.equal(getFootballMatch('football-101')?.team_a_score, 1);
  assert.equal(getFootballMatches().length, 1);
  assert.equal(getFootballMarket('football-101')?.back_odds_a, 1.8);
  setFootballMarket('football-101', { back_odds_a: 1.7 });
  assert.equal(getFootballMarket('football-101')?.back_odds_a, 1.7);
});
