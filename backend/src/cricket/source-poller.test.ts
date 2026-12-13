import test from 'node:test';
import assert from 'node:assert/strict';
import { pollCricketSourceOnce, createCricketSourcePollingWorker } from './source-poller';

const validScore = (sourceMatchId: string) => ({
  sourceMatchId, teamA: 'India', teamB: 'Australia', innings: 1,
  battingTeam: 'India', bowlingTeam: 'Australia', runs: 0, wickets: 0,
  legalBalls: 0, extras: 0, striker: null, nonStriker: null,
  currentBowler: null, deliveries: [],
});

const config = { enabled: true, permissionApproved: true, sourceUrl: 'https://scores.example.org/live', pollIntervalSeconds: 5 };
const mapping = [{ matchId: 'app-match-1', sourceMatchId: 'source-match-1', enabled: true }];
const adapter = {
  sourceName: 'TEST_SOURCE',
  supports: (url: string) => url.startsWith('https://scores.example.org/'),
  readScore: async ({ sourceMatchId }: { sourceUrl: string; sourceMatchId: string }) => validScore(sourceMatchId),
};

test('poller does not read or persist when permission is missing', async () => {
  let persisted = 0;
  const result = await pollCricketSourceOnce({ ...config, permissionApproved: false }, mapping, adapter, async () => { persisted++; });
  assert.equal(result.status, 'permission_required');
  assert.equal(persisted, 0);
});

test('poller does not read or persist while disabled', async () => {
  let persisted = 0;
  const result = await pollCricketSourceOnce({ ...config, enabled: false }, mapping, adapter, async () => { persisted++; });
  assert.equal(result.status, 'disabled');
  assert.equal(persisted, 0);
});

test('poller persists only enabled mappings through the injected persistence boundary', async () => {
  const saved: string[] = [];
  const result = await pollCricketSourceOnce(config, [...mapping, { ...mapping[0], matchId: 'disabled-match', enabled: false }], adapter,
    async ({ matchId, snapshot }) => { saved.push(matchId + ':' + snapshot.sourceMatchId); });
  assert.deepEqual(saved, ['app-match-1:source-match-1']);
  assert.equal(result.imported, 1);
  assert.equal(result.skipped, 1);
});

test('poller rejects a source match id mismatch without persisting', async () => {
  let persisted = 0;
  const badAdapter = { ...adapter, readScore: async () => validScore('different-source-match') };
  const result = await pollCricketSourceOnce(config, mapping, badAdapter, async () => { persisted++; });
  assert.equal(result.failed, 1);
  assert.equal(persisted, 0);
});

test('polling worker validates interval and prevents overlapping ticks', async () => {
  assert.throws(() => createCricketSourcePollingWorker(async () => ({status:'disabled',imported:0,failed:0,skipped:0}), 2), /INVALID_CRICKET_SOURCE_POLL_INTERVAL/);
  let release!: () => void;
  let calls = 0;
  const worker = createCricketSourcePollingWorker(async () => {
    calls++;
    await new Promise<void>(resolve => { release = resolve; });
    return {status:'completed',imported:0,failed:0,skipped:0};
  }, 5);
  const first = worker.pollNow();
  await worker.pollNow();
  assert.equal(calls, 1);
  release();
  await first;
  worker.stop();
});
