export interface OpenBetMatchReference { match_id?: unknown }

/**
 * Fair, in-process pagination over OPEN bet references. A page is retained in
 * memory until every distinct match ID from it has been handed to the poller,
 * so the 40-match work cap never discards the remainder of a page.
 */
export class OpenBetMatchCursor {
  private offset = 0;
  private exhausted = false;
  private pending: string[] = [];
  private pendingSet = new Set<string>();
  private cycleSeen = new Set<string>();

  constructor(private readonly pageSize = 1000) {}

  async take(
    fetchPage: (offset: number, limit: number) => Promise<OpenBetMatchReference[]>,
    maxMatches = 40,
  ): Promise<string[]> {
    if (this.exhausted && this.pending.length === 0) {
      this.offset = 0;
      this.exhausted = false;
      this.cycleSeen.clear();
    }

    while (this.pending.length < maxMatches && !this.exhausted) {
      const rows = await fetchPage(this.offset, this.pageSize);
      this.offset += rows.length;
      for (const row of rows) {
        const id = String(row.match_id || '');
        if (!/^[A-Za-z0-9_-]{1,80}$/.test(id) || this.cycleSeen.has(id)) continue;
        this.cycleSeen.add(id);
        this.pending.push(id);
        this.pendingSet.add(id);
      }
      if (rows.length < this.pageSize) this.exhausted = true;
    }

    const result = this.pending.splice(0, maxMatches);
    for (const id of result) this.pendingSet.delete(id);
    if (this.exhausted && this.pending.length === 0) {
      // Reset on the next take, not before the current batch is returned.
    }
    return result;
  }
}
