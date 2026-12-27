import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';

const migration = await readFile(
  resolve(process.cwd(), 'supabase/migrations/20261227120000_andar_bahar_dual_engine.sql'),
  'utf8',
);

test('Andar Bahar engine config allows exactly one selected engine', () => {
  assert.ok(migration.includes("CHECK (active_engine IN ('ENGINE_1', 'ENGINE_2'))"));
  assert.ok(migration.includes("VALUES (1, 'ENGINE_1')"));
  assert.ok(migration.includes('ON CONFLICT (id) DO NOTHING'));
});

test('Andar Bahar engine selection is auditable and not client-writable', () => {
  assert.ok(migration.includes('CREATE TABLE IF NOT EXISTS public.andar_bahar_engine_audit'));
  assert.ok(migration.includes('ENABLE ROW LEVEL SECURITY'));
  assert.ok(migration.includes('FROM anon, authenticated'));
  assert.ok(migration.includes('TO service_role'));
  assert.ok(migration.includes('CREATE OR REPLACE FUNCTION public.set_andar_bahar_engine_config'));
  assert.ok(migration.includes('FOR UPDATE'));
});
