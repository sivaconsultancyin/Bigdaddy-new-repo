export type CricketAdminFeedItem = { status?: string | null };

export function splitCricketAdminFeed<T extends CricketAdminFeedItem>(items: T[]): { upcoming: T[]; live: T[] } {
  const upcoming: T[] = [];
  const live: T[] = [];
  for (const item of items) {
    const status = String(item.status || '').toUpperCase().replace(/[\s-]+/g, '_');
    if (status === 'LIVE' || status === 'INNINGS_BREAK') live.push(item);
    else if (!['COMPLETED', 'CANCELLED', 'ABANDONED'].includes(status)) upcoming.push(item);
  }
  return { upcoming, live };
}
