/**
 * Normalize provider fixture labels into the small set of formats understood
 * by player publishing and automatic odds pricing.
 */
export function normalizeCricketFeedFormat(formatValue: unknown, tournamentValue: unknown): string | null {
  const raw = String(formatValue ?? '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
  const label = `${raw} ${String(tournamentValue ?? '')}`.toUpperCase();
  // Softball is a distinct provider sport/format and must not be hidden by cricket-only filters.
  if (/SOFTBALL/.test(label)) return 'SOFTBALL';
  if (/T20|TWENTY20|BIG BASH|SUPER SMASH|INDIAN PREMIER LEAGUE|SYED MUSHTAQ ALI|MAHARAJA TROPHY|TAMIL NADU PREMIER LEAGUE|KARNATAKA PREMIER LEAGUE/.test(label)) return 'T20';
  if (/ODI|LIST.?A|ONE.?DAY|VIJAY HAZARE|DEODHAR TROPHY/.test(label)) return 'ODI';
  if (/\bTEST\b|TEST MATCH|FIRST.?CLASS|MULTI.?DAY|FOUR.?DAY|RED.?BALL|RANJI TROPHY|DULEEP TROPHY|IRANI CUP/.test(label)) return 'TEST';
  // "League-Domestic" normalizes to LEAGUE_DOMESTIC; underscore is a word
  // character, so a plain \bLEAGUE\b check misses this provider format.
  if (/(^|[_\s-])LEAGUE([_\s-]|$)/.test(label)) return 'LEAGUE';
  return raw || null;
}


/** Return a legal-overs cap only when the provider metadata identifies a known limited-overs format. */
export function cricketFormatOversLimit(formatValue: unknown, tournamentValue: unknown): number {
  const format = normalizeCricketFeedFormat(formatValue, tournamentValue);
  if (format === 'ODI') return 50;
  if (format === 'T20') return 20;
  // LEAGUE/DOMESTIC is a competition/category label, not a match length.
  // Keep the cap unknown rather than silently treating every domestic match as T20.
  return 0;
}
