const VALIDATION_ONLY_PROBE_PATHS = new Set([
  // Express exposes these paths after stripping the /api mount prefix.
  '/login',
  '/register-referral',
  '/create-user',
  // Also accept the full paths used by reverse proxies that preserve the prefix.
  '/auth/login',
  '/auth/register-referral',
  '/auth/create-user',
]);

/** Ignore expected empty-body validation probes; they must never be treated as service failures. */
export function isExpectedValidationProbe(path: string, statusCode: number): boolean {
  return (statusCode === 400 || statusCode === 422) && VALIDATION_ONLY_PROBE_PATHS.has(path);
}

/** Match the login endpoint regardless of whether the /api/auth mount is stripped. */
export function isLoginPath(path: string): boolean {
  return path === '/login' || path === '/auth/login';
}
