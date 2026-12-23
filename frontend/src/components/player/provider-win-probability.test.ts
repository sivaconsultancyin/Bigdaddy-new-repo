import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeProviderWinProbability } from './provider-win-probability';

test('maps provider team1/team2 percentages to the actual match team names', () => {
  assert.deepEqual(normalizeProviderWinProbability({ team1: 70, team2: 30, drawTiePercent: 0, lastUpdatedOver: 19 }, 'India', 'Sri Lanka'),
    { probabilities: { India: 70, 'Sri Lanka': 30 }, drawTiePercent: 0, lastUpdatedOver: 19 });
});
test('normalizes nested Provider team1/team2 percentages', () => {
  assert.deepEqual(normalizeProviderWinProbability({ probabilities: { team1: 70, team2: 30 } }, 'India', 'Sri Lanka'),
    { probabilities: { India: 70, 'Sri Lanka': 30 }, drawTiePercent: null, lastUpdatedOver: null });
});
test('keeps already-normalized team-keyed provider probabilities', () => {
  assert.deepEqual(normalizeProviderWinProbability({ probabilities: { India: 64.5, 'Sri Lanka': 35.5 } }, 'India', 'Sri Lanka'),
    { probabilities: { India: 64.5, 'Sri Lanka': 35.5 }, drawTiePercent: null, lastUpdatedOver: null });
});
test('does not invent percentages when provider values are absent or invalid', () => {
  assert.equal(normalizeProviderWinProbability(null, 'India', 'Sri Lanka'), null);
  assert.equal(normalizeProviderWinProbability({ team1: 'unknown', team2: 120 }, 'India', 'Sri Lanka'), null);
});
test('supports partial provider values without manufacturing the missing team percentage', () => {
  assert.deepEqual(normalizeProviderWinProbability({ team1: 55, team2: null, lastUpdatedOver: '12.4' }, 'India', 'Sri Lanka'),
    { probabilities: { India: 55 }, drawTiePercent: null, lastUpdatedOver: 12.4 });
});
