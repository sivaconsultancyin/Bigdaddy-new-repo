import assert from 'node:assert/strict';
import test from 'node:test';
import { ScoreDrivenOddsRefreshGate } from './score-driven-odds-refresh-gate';

test('allows the first score snapshot for a match', () => {
  const gate = new ScoreDrivenOddsRefreshGate(10_000);
  assert.equal(gate.shouldRefresh('match-1', 'score-a', 1_000), true);
});

test('skips identical score snapshots inside the liquidity heartbeat window', () => {
  const gate = new ScoreDrivenOddsRefreshGate(10_000);
  assert.equal(gate.shouldRefresh('match-1', 'score-a', 1_000), true);
  assert.equal(gate.shouldRefresh('match-1', 'score-a', 4_000), false);
  assert.equal(gate.shouldRefresh('match-1', 'score-a', 10_999), false);
  assert.equal(gate.shouldRefresh('match-1', 'score-a', 11_000), true);
});

test('reprices immediately when the score changes', () => {
  const gate = new ScoreDrivenOddsRefreshGate(10_000);
  assert.equal(gate.shouldRefresh('match-1', 'score-a', 1_000), true);
  assert.equal(gate.shouldRefresh('match-1', 'score-b', 1_001), true);
});

test('keeps refresh gates isolated by match and supports retry after heartbeat', () => {
  const gate = new ScoreDrivenOddsRefreshGate(10_000);
  assert.equal(gate.shouldRefresh('match-1', 'score-a', 1_000), true);
  assert.equal(gate.shouldRefresh('match-2', 'score-a', 1_001), true);
  assert.equal(gate.shouldRefresh('match-1', 'score-a', 11_000), true);
  gate.clear('match-1');
  assert.equal(gate.shouldRefresh('match-1', 'score-a', 11_001), true);
});
