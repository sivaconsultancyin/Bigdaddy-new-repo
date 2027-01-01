import { createHmac, timingSafeEqual } from 'node:crypto';

export type CricketBetIntent = {
  eventId: string;
  playerUserId: string;
  matchId: string;
  marketId: string;
  selectionId: string;
  side: 'BACK' | 'LAY';
  stakePaise: number;
  displayedOdds: number;
  quoteVersion: number;
  idempotencyKey: string;
};

export type CricketBetDecision = {
  accepted: boolean;
  decisionId: string;
  matchId: string;
  quoteVersion: number;
  acceptedOdds?: number;
  liabilityPaise?: number;
  reason?: string;
  expiresAt?: string;
};

/** BigDaddy sends this only after a player presses Place Bet; never poll for quotes. */
export async function submitCricketBetIntent(
  apiBaseUrl: string,
  sharedSecret: string,
  intent: CricketBetIntent,
  fetchImpl: typeof fetch = fetch,
): Promise<CricketBetDecision> {
  if (!apiBaseUrl.trim() || !sharedSecret.trim() ||
      !intent.eventId.trim() || intent.eventId.length > 160 ||
      !intent.playerUserId.trim() || intent.playerUserId.length > 160 ||
      !intent.matchId.trim() || intent.matchId.length > 80 ||
      !intent.marketId.trim() || intent.marketId.length > 160 ||
      !intent.selectionId.trim() || intent.selectionId.length > 120 ||
      !Number.isSafeInteger(intent.stakePaise) || intent.stakePaise <= 0 ||
      intent.stakePaise > 1_000_000_000_000 ||
      !Number.isFinite(intent.displayedOdds) || intent.displayedOdds <= 1 || intent.displayedOdds > 1000 ||
      !Number.isSafeInteger(intent.quoteVersion) || intent.quoteVersion < 1 ||
      !intent.idempotencyKey.trim() || intent.idempotencyKey.length > 128) {
    throw new Error('INVALID_CRICKET_BET_INTENT');
  }
  const body = JSON.stringify(intent);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', sharedSecret)
    .update(timestamp + '.' + body)
    .digest('hex');
  const response = await fetchImpl(new URL('/api/exchange/bets/validate', apiBaseUrl), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-bigdaddy-timestamp': timestamp,
      'x-bigdaddy-signature': 'sha256=' + signature,
      'idempotency-key': intent.idempotencyKey,
    },
    body,
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('CRICKET_BET_VALIDATION_FAILED_' + response.status);
  const decision = await response.json() as CricketBetDecision;
  if (decision.matchId !== intent.matchId || decision.quoteVersion !== intent.quoteVersion ||
      typeof decision.accepted !== 'boolean' || !decision.decisionId) {
    throw new Error('INVALID_CRICKET_BET_DECISION');
  }
  return decision;
}

/** Verify signed Cricket API push events before applying cache/ledger side effects. */
export function verifyCricketWebhook(
  rawBody: string,
  timestamp: string,
  signatureHeader: string,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!/^\d+$/.test(timestamp) || Math.abs(nowSeconds - Number(timestamp)) > 300 ||
      !signatureHeader.startsWith('sha256=')) return false;
  const suppliedHex = signatureHeader.slice(7);
  if (!/^[a-f0-9]{64}$/i.test(suppliedHex)) return false;
  const expected = createHmac('sha256', secret).update(timestamp + '.' + rawBody).digest();
  const supplied = Buffer.from(suppliedHex, 'hex');
  return supplied.length === expected.length && timingSafeEqual(expected, supplied);
}
