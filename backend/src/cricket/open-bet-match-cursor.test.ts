import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OpenBetMatchCursor } from './open-bet-match-cursor';

test('retains IDs beyond the per-cycle work cap and eventually polls every match', async () => {
  const rows = Array.from({ length: 7 }, (_, index) => ({ match_id: `match-${index + 1}` }));
  const cursor = new OpenBetMatchCursor(3);
  const fetchPage = async (offset: number, limit: number) => rows.slice(offset, offset + limit);

  assert.deepEqual(await cursor.take(fetchPage, 2), ['match-1', 'match-2']);
  assert.deepEqual(await cursor.take(fetchPage, 2), ['match-3', 'match-4']);
  assert.deepEqual(await cursor.take(fetchPage, 2), ['match-5', 'match-6']);
  assert.deepEqual(await cursor.take(fetchPage, 2), ['match-7']);
  // Once the full set is consumed, the next cycle starts at the beginning.
  assert.deepEqual(await cursor.take(fetchPage, 2), ['match-1', 'match-2']);
});

test('deduplicates bet rows by match ID across page boundaries', async () => {
  const rows = [
    { match_id: 'match-a' }, { match_id: 'match-a' }, { match_id: 'match-b' },
    { match_id: 'match-b' }, { match_id: 'match-c' },
  ];
  const cursor = new OpenBetMatchCursor(2);
  const fetchPage = async (offset: number, limit: number) => rows.slice(offset, offset + limit);

  assert.deepEqual(await cursor.take(fetchPage, 2), ['match-a', 'match-b']);
  assert.deepEqual(await cursor.take(fetchPage, 2), ['match-c']);
});

test('ignores malformed and empty match references', async () => {
  const cursor = new OpenBetMatchCursor(5);
  const rows = [{ match_id: '' }, { match_id: 'bad id' }, { match_id: 'valid_1' }];
  assert.deepEqual(await cursor.take(async () => rows, 5), ['valid_1']);
});
