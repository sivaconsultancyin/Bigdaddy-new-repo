/**
 * Throttles the durable exchange score-freshness heartbeat independently from
 * transient odds repricing. Provider score pushes can arrive every 3 seconds,
 * but the exchange only requires a fresh persisted timestamp within 20 seconds.
 */
export class ExchangeScoreHeartbeatGate {
  private readonly lastRefreshByMatch = new Map<string, number>();

  constructor(private readonly heartbeatIntervalMs = 15_000) {
    if (!Number.isFinite(heartbeatIntervalMs) || heartbeatIntervalMs <= 0 || heartbeatIntervalMs >= 20_000) {
      throw new Error('INVALID_EXCHANGE_SCORE_HEARTBEAT_INTERVAL');
    }
  }

  shouldRefresh(matchId: string, now = Date.now()): boolean {
    const key = String(matchId || '').trim();
    if (!key) throw new Error('INVALID_EXCHANGE_SCORE_HEARTBEAT_MATCH_ID');
    const previous = this.lastRefreshByMatch.get(key);
    if (previous !== undefined && now - previous < this.heartbeatIntervalMs) return false;
    this.lastRefreshByMatch.set(key, now);
    return true;
  }

  clear(matchId: string): void {
    this.lastRefreshByMatch.delete(String(matchId || '').trim());
  }

  reset(): void {
    this.lastRefreshByMatch.clear();
  }
}
