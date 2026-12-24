/**
 * Suppresses repeated score-driven odds repricing for identical provider score
 * states. A short heartbeat still allows order-book liquidity changes to be
 * reflected when the scoreboard itself has not changed.
 */
export class ScoreDrivenOddsRefreshGate {
  private readonly lastRefreshByMatch = new Map<string, { fingerprint: string; attemptedAt: number }>();

  constructor(private readonly unchangedScoreIntervalMs = 10_000) {
    if (!Number.isFinite(unchangedScoreIntervalMs) || unchangedScoreIntervalMs < 0) {
      throw new Error('INVALID_ODDS_REFRESH_INTERVAL');
    }
  }

  shouldRefresh(matchId: string, fingerprint: string, now = Date.now()): boolean {
    const key = String(matchId || '').trim();
    if (!key) throw new Error('INVALID_ODDS_REFRESH_MATCH_ID');
    const previous = this.lastRefreshByMatch.get(key);
    if (previous && previous.fingerprint === fingerprint
      && now - previous.attemptedAt < this.unchangedScoreIntervalMs) {
      return false;
    }
    this.lastRefreshByMatch.set(key, { fingerprint, attemptedAt: now });
    return true;
  }

  clear(matchId?: string): void {
    if (matchId === undefined) this.lastRefreshByMatch.clear();
    else this.lastRefreshByMatch.delete(String(matchId));
  }
}
