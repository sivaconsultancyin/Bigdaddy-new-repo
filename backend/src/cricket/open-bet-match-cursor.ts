export interface OpenBetMatchReference { match_id?: unknown; has_open_bets?: boolean; is_live?: boolean }

/**
 * Keyset pagination over OPEN bet references. Only match_id is needed because
 * each match is polled once; advancing past duplicate bet rows for that match
 * is safe. Unlike OFFSET, status changes cannot shift later rows backwards.
 */
export class OpenBetMatchCursor {
  private afterMatchId: string | null = null;
  private exhausted = false;
  private pending: string[] = [];
  private cycleSeen = new Set<string>();

  constructor(private readonly pageSize = 1000) {}

  async take(
    fetchPage: (afterMatchId: string | null, limit: number) => Promise<OpenBetMatchReference[]>,
    maxMatches = 40,
  ): Promise<string[]> {
    if (this.exhausted && this.pending.length === 0) {
      this.afterMatchId = null;
      this.exhausted = false;
      this.cycleSeen.clear();
    }

    while (this.pending.length < maxMatches && !this.exhausted) {
      const rows = await fetchPage(this.afterMatchId, this.pageSize);
      if (rows.length === 0) {
        this.exhausted = true;
        break;
      }

      const lastId = String(rows[rows.length - 1]?.match_id || '');
      if (!lastId || (this.afterMatchId !== null && lastId <= this.afterMatchId)) {
        this.exhausted = true;
        break;
      }
      this.afterMatchId = lastId;

      for (const row of rows) {
        const id = String(row.match_id || '');
        if (!/^[A-Za-z0-9_-]{1,80}$/.test(id) || this.cycleSeen.has(id)) continue;
        if (row.has_open_bets === false && row.is_live !== true) continue;
        this.cycleSeen.add(id);
        this.pending.push(id);
      }
      if (rows.length < this.pageSize) this.exhausted = true;
    }

    return this.pending.splice(0, maxMatches);
  }
}
