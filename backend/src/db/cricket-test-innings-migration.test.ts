import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';

const migration = await readFile(resolve(process.cwd(), 'supabase/migrations/20261223010000_cricket_test_innings_support.sql'), 'utf8');
const fixtureSync = await readFile(resolve(process.cwd(), 'backend/src/cricket/blacff07-fixture-sync.ts'), 'utf8');
const liveSync = await readFile(resolve(process.cwd(), 'backend/src/cricket/blacff07-live-score-sync.ts'), 'utf8');

test('canonical cricket matches allow all four Test innings', () => {
  assert.ok(migration.includes('DROP CONSTRAINT IF EXISTS cricket_matches_current_innings_check'));
  assert.match(migration, /CHECK\s*\(current_innings\s+BETWEEN\s+1\s+AND\s+4\)/i);
});

test('provider sync preserves four-innings Test progress in canonical matches', () => {
  assert.ok(fixtureSync.includes('current_innings: Math.max(1, Math.min(4, Number(score.current_innings) || 1))'));
  assert.ok(liveSync.includes('normalizePlayerMatchInnings(row.current_innings, 1)'));
  assert.ok(liveSync.includes('Math.min(4, selected)'));
});
