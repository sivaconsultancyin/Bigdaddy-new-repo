import assert from 'node:assert/strict';
import test from 'node:test';
import { ExchangeScoreHeartbeatGate } from './exchange-score-heartbeat-gate';

test('allows the first durable exchange score heartbeat', () => {
  const gate = new ExchangeScoreHeartbeatGate(15_000);
  assert.equal(gate.shouldRefresh('match-1', 1_000), true);
});

test('coalesces frequent score pushes while keeping the heartbeat under the 20-second stale limit', () => {
  const gate = new ExchangeScoreHeartbeatGate(15_000);
  assert.equal(gate.shouldRefresh('match-1', 1_000), true);
  assert.equal(gate.shouldRefresh('match-1', 4_000), false);
  assert.equal(gate.shouldRefresh('match-1', 15_999), false);
  assert.equal(gate.shouldRefresh('match-1', 16_000), true);
});

test('keeps different matches independent and allows immediate retry after a failed write', () => {
  const gate = new ExchangeScoreHeartbeatGate(15_000);
  assert.equal(gate.shouldRefresh('match-1', 1_000), true);
  assert.equal(gate.shouldRefresh('match-2', 1_001), true);
  assert.equal(gate.shouldRefresh('match-1', 1_002), false);
  gate.clear('match-1');
  assert.equal(gate.shouldRefresh('match-1', 1_003), true);
  assert.equal(gate.shouldRefresh('match-2', 1_004), false);
});

test('rejects intervals that could exceed the exchange 20-second stale-score limit', () => {
  assert.throws(() => new ExchangeScoreHeartbeatGate(20_000), /INVALID_EXCHANGE_SCORE_HEARTBEAT_INTERVAL/);
  assert.throws(() => new ExchangeScoreHeartbeatGate(0), /INVALID_EXCHANGE_SCORE_HEARTBEAT_INTERVAL/);
});
