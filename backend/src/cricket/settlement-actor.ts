const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SettlementActorLookups {
  findActiveUserById: (id: string) => Promise<string | null>;
  findActiveOwner: () => Promise<string | null>;
}

/**
 * Resolve an actor accepted by settlement audit foreign keys.
 * Provider/system creator labels are not user IDs and must fall back to an
 * active Owner. UUID-shaped IDs are also checked against active users before use.
 */
export async function resolveSettlementActorId(
  candidate: unknown,
  lookups: SettlementActorLookups,
): Promise<string> {
  const candidateId = String(candidate ?? '').trim();
  if (UUID_PATTERN.test(candidateId)) {
    const activeUserId = await lookups.findActiveUserById(candidateId);
    if (activeUserId) return activeUserId;
  }

  const ownerId = await lookups.findActiveOwner();
  if (ownerId) return ownerId;

  throw new Error('CRICKET_AUTO_SETTLEMENT_ACTOR_NOT_FOUND');
}
