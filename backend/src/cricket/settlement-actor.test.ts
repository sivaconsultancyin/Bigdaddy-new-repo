import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveSettlementActorId } from './settlement-actor';

const userId = 'b7d3c6e2-8b6e-4d8a-9c51-6e6a3d8e2b10';
const ownerId = '6a9c5d20-4e4c-4b77-9c7d-8a3e4f5b6c70';

test('uses an active user creator when the UUID exists', async () => {
  const result = await resolveSettlementActorId(userId, {
    findActiveUserById: async (id) => id,
    findActiveOwner: async () => { throw new Error('owner fallback should not run'); },
  });
  assert.equal(result, userId);
});

test('falls back to active Owner for provider system creator IDs', async () => {
  let userLookupCalled = false;
  const result = await resolveSettlementActorId('system:cricket-api', {
    findActiveUserById: async () => { userLookupCalled = true; return null; },
    findActiveOwner: async () => ownerId,
  });
  assert.equal(userLookupCalled, false);
  assert.equal(result, ownerId);
});

test('falls back to active Owner when a UUID creator is not an active user', async () => {
  const result = await resolveSettlementActorId(userId, {
    findActiveUserById: async () => null,
    findActiveOwner: async () => ownerId,
  });
  assert.equal(result, ownerId);
});

test('fails closed when no valid active Owner is available', async () => {
  await assert.rejects(
    resolveSettlementActorId('system:cricket-api', {
      findActiveUserById: async () => null,
      findActiveOwner: async () => null,
    }),
    { message: 'CRICKET_AUTO_SETTLEMENT_ACTOR_NOT_FOUND' },
  );
});
