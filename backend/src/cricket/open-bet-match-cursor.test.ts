import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OpenBetMatchCursor } from './open-bet-match-cursor';

test('retains IDs beyond the per-cycle work cap and eventually polls every match', async () => {
  const rows = Array.from({ length: 7 }, (_, index) => ({ match_id: `match-${index + 1}` }));
  const cursor = new OpenBetMatchCursor(3);
  const fetchPage = async (after: string | null, limit: number) =>
    rows.filter((row) => after === null || row.match_id > after).slice(0, limit);

  assert.deepEqual(await cursor.take(fetchPage, 2), ['match-1', 'match-2']);
  assert.deepEqual(await cursor.take(fetchPage, 2), ['match-3', 'match-4']);
  assert.deepEqual(await cursor.take(fetchPage, 2), ['match-5', 'match-6']);
  assert.deepEqual(await cursor.take(fetchPage, 2), ['match-7']);
  assert.deepEqual(await cursor.take(fetchPage, 2), ['match-1', 'match-2']);
});

test('keyset traversal does not skip later matches when earlier OPEN rows settle mid-cycle', async () => {
  let rows = ['match-a', 'match-b', 'match-c', 'match-d', 'match-e']
    .map((match_id) => ({ match_id }));
  const cursor = new OpenBetMatchCursor(2);
  const fetchPage = async (after: string | null, limit: number) =>
    rows.filter((row) => after === null || row.match_id > after).slice(0, limit);

  assert.deepEqual(await cursor.take(fetchPage, 1), ['match-a']);
  rows = rows.filter((row) => row.match_id !== 'match-a');
  assert.deepEqual(await cursor.take(fetchPage, 1), ['match-b']);
  rows = rows.filter((row) => row.match_id !== 'match-b');
  assert.deepEqual(await cursor.take(fetchPage, 2), ['match-c', 'match-d']);
  assert.deepEqual(await cursor.take(fetchPage, 2), ['match-e']);
});

test('deduplicates bet rows by match ID across page boundaries', async () => {
  const rows = [
    { match_id: 'match-a' }, { match_id: 'match-a' }, { match_id: 'match-b' },
    { match_id: 'match-b' }, { match_id: 'match-c' },
  ];
  const cursor = new OpenBetMatchCursor(2);
  const fetchPage = async (after: string | null, limit: number) =>
    rows.filter((row) => after === null || row.match_id > after).slice(0, limit);

  assert.deepEqual(await cursor.take(fetchPage, 2), ['match-a', 'match-b']);
  assert.deepEqual(await cursor.take(fetchPage, 2), ['match-c']);
});

test('ignores malformed and empty match references', async () => {
  const cursor = new OpenBetMatchCursor(5);
  const rows = [{ match_id: '' }, { match_id: 'bad id' }, { match_id: 'valid_1' }];
  assert.deepEqual(await cursor.take(async () => rows, 5), ['valid_1']);
});

test('advances across provider matches without OPEN bets without spending the poll budget', async () => {
  const rows = [
    { match_id: 'match-a', has_open_bets: false },
    { match_id: 'match-b', has_open_bets: false },
    { match_id: 'match-c', has_open_bets: true },
    { match_id: 'match-d', has_open_bets: false },
    { match_id: 'match-e', has_open_bets: true },
  ];
  const cursor = new OpenBetMatchCursor(5);
  const fetchPage = async (after: string | null, limit: number) =>
    rows.filter((row) => after === null || row.match_id > after).slice(0, limit);
  assert.deepEqual(await cursor.take(fetchPage, 2), ['match-c', 'match-e']);
  assert.deepEqual(await cursor.take(fetchPage, 2), ['match-c', 'match-e']);
});


test('includes active live matches without OPEN bets for terminal result capture', async () => {
  const rows = [
    { match_id: 'scheduled-no-bets', has_open_bets: false, is_live: false },
    { match_id: 'live-no-bets', has_open_bets: false, is_live: true },
    { match_id: 'open-scheduled', has_open_bets: true, is_live: false },
  ];
  const cursor = new OpenBetMatchCursor(5);
  assert.deepEqual(await cursor.take(async () => rows, 5), ['live-no-bets', 'open-scheduled']);
});
