import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';

const migrationPath = resolve(process.cwd(), 'supabase/migrations/20261213170000_cricket_batting_positions_undo_and_runout.sql');
const migration = await readFile(migrationPath, 'utf8');

type ExtraType = 'NONE' | 'WIDE' | 'NO_BALL' | 'BYE' | 'LEG_BYE' | 'PENALTY';

function completedRuns(type: ExtraType, batterRuns: number, extras: number): number {
  const total = batterRuns + extras;
  if (type === 'WIDE' || type === 'NO_BALL') return total - 1;
  if (type === 'PENALTY') return 0;
  return total;
}

function nextEnds(striker: string, nonStriker: string, type: ExtraType, batterRuns: number, extras: number, legalBallsBefore: number) {
  let ends: [string, string] = [striker, nonStriker];
  if (completedRuns(type, batterRuns, extras) % 2 === 1) ends = [ends[1], ends[0]];
  const legal = type !== 'WIDE' && type !== 'NO_BALL';
  if (legal && (legalBallsBefore + 1) % 6 === 0) ends = [ends[1], ends[0]];
  return ends;
}

test('SQL excludes the one-run wide/no-ball penalty from strike rotation', () => {
  assert.match(migration, /IF p_extra_type IN \('WIDE','NO_BALL'\) THEN\s+completed_runs:=total-1;/i);
  assert.match(migration, /ELSIF p_extra_type='PENALTY' THEN\s+completed_runs:=0;/i);
  assert.match(migration, /ELSE\s+completed_runs:=total;\s+END IF;/i);
  assert.match(migration, /IF completed_runs%2=1 THEN/i);
});

test('odd completed runs rotate on no-balls and wides, not on their penalty run', () => {
  assert.deepEqual(nextEnds('A', 'B', 'NO_BALL', 1, 1, 0), ['B', 'A']);
  assert.deepEqual(nextEnds('A', 'B', 'NO_BALL', 0, 2, 0), ['B', 'A']);
  assert.deepEqual(nextEnds('A', 'B', 'WIDE', 0, 2, 0), ['B', 'A']);
  assert.deepEqual(nextEnds('A', 'B', 'WIDE', 0, 1, 0), ['A', 'B']);
});

test('byes and leg-byes rotate by completed runs; penalty runs do not rotate', () => {
  assert.deepEqual(nextEnds('A', 'B', 'BYE', 0, 1, 0), ['B', 'A']);
  assert.deepEqual(nextEnds('A', 'B', 'LEG_BYE', 0, 2, 0), ['A', 'B']);
  assert.deepEqual(nextEnds('A', 'B', 'PENALTY', 0, 5, 0), ['A', 'B']);
});

test('only a legal sixth ball causes the end-of-over rotation', () => {
  assert.deepEqual(nextEnds('A', 'B', 'NONE', 0, 0, 5), ['B', 'A']);
  assert.deepEqual(nextEnds('A', 'B', 'WIDE', 0, 1, 5), ['A', 'B']);
  assert.deepEqual(nextEnds('A', 'B', 'NO_BALL', 0, 1, 5), ['A', 'B']);
});
