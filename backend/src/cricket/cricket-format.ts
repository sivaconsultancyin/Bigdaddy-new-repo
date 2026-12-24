/**
 * Normalize provider fixture labels into the small set of formats understood
 * by player publishing and automatic odds pricing.
 */
export function normalizeCricketFeedFormat(formatValue: unknown, tournamentValue: unknown): string | null {
  const raw = String(formatValue ?? '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
  const label = `${raw} ${String(tournamentValue ?? '')}`.toUpperCase();
  if (/T20|TWENTY20|BIG BASH|SUPER SMASH|INDIAN PREMIER LEAGUE/.test(label)) return 'T20';
  if (/ODI|LIST.?A|ONE.?DAY|VIJAY HAZARE/.test(label)) return 'ODI';
  if (/\bTEST\b|TEST MATCH|FIRST.?CLASS|MULTI.?DAY|FOUR.?DAY|RED.?BALL/.test(label)) return 'TEST';
  // "League-Domestic" normalizes to LEAGUE_DOMESTIC; underscore is a word
  // character, so a plain \bLEAGUE\b check misses this provider format.
  if (/(^|[_\s-])LEAGUE([_\s-]|$)/.test(label)) return 'LEAGUE';
  return raw || null;
}
