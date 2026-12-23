export type CricketAdminFeedItem = { status?: string | null };

export function splitCricketAdminFeed<T extends CricketAdminFeedItem>(items: T[]): { upcoming: T[]; live: T[]; completed: T[] } {
  const upcoming: T[] = [];
  const live: T[] = [];
  const completed: T[] = [];
  for (const item of items) {
    const status = String(item.status || '').toUpperCase().replace(/[\s-]+/g, '_');
    if (['LIVE', 'IN_PROGRESS', 'INNINGS_BREAK'].includes(status)) live.push(item);
    else if (['COMPLETED', 'FINISHED', 'RESULT'].includes(status)) completed.push(item);
    else if (!['CANCELLED', 'ABANDONED', 'NO_RESULT'].includes(status)) upcoming.push(item);
  }
  return { upcoming, live, completed };
}
