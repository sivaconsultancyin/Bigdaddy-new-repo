import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isProviderScoreLive } from './provider-live-status';

const now = Date.parse('2026-12-20T15:30:00.000Z');

test('keeps explicit provider live states live without requiring score evidence', () => {
  assert.equal(isProviderScoreLive({ status: 'LIVE' }, now), true);
  assert.equal(isProviderScoreLive({ status: 'in progress' }, now), true);
  assert.equal(isProviderScoreLive({ status: 'INNINGS_BREAK' }, now), true);
});

test('promotes UNKNOWN provider status when a fresh score is present', () => {
  assert.equal(isProviderScoreLive({
    status: 'UNKNOWN', runs: 17, wickets: 2, legal_balls: 18,
    last_synced_at: '2026-12-20T15:29:00.000Z',
  }, now), true);
  assert.equal(isProviderScoreLive({
    status: 'UNKNOWN', score_text: '57/0 (3.5 Ov)',
    last_synced_at: '2026-12-20T15:29:00.000Z',
  }, now), true);
  assert.equal(isProviderScoreLive({
    status: 'UNKNOWN', score_text: '0/0',
    last_synced_at: '2026-12-20T15:29:00.000Z',
  }, now), true);
});

test('does not promote stale, scoreless, or terminal UNKNOWN rows', () => {
  assert.equal(isProviderScoreLive({
    status: 'UNKNOWN', runs: 57, last_synced_at: '2026-12-20T14:00:00.000Z',
  }, now), false);
  assert.equal(isProviderScoreLive({
    status: 'UNKNOWN', runs: 0, wickets: 0, legal_balls: 0,
    last_synced_at: '2026-12-20T15:29:00.000Z',
  }, now), false);
  assert.equal(isProviderScoreLive({
    status: 'COMPLETED', runs: 57, last_synced_at: '2026-12-20T15:29:00.000Z',
  }, now), false);
});
