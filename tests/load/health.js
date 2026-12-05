import http from 'k6/http';
import { check, sleep, fail } from 'k6';

const baseUrl = (__ENV.BASE_URL || '').replace(/\/+$/, '');
if (!baseUrl.startsWith('https://')) fail('BASE_URL must be HTTPS for an isolated test environment.');
if (baseUrl.includes('bigdaddy-casino-backend-6ig0.onrender.com') || baseUrl.includes('bigdaddy-casino-frontend.onrender.com')) {
  fail('Production Bigdaddy URLs are blocked from this load-test workflow.');
}

export const options = {
  vus: Number(__ENV.VUS || 10),
  duration: __ENV.DURATION || '30s',
  thresholds: { http_req_failed: ['rate<0.01'], http_req_duration: ['p(95)<1500'] },
};

export default function () {
  const response = http.get(\`\${baseUrl}/api/health\`, {
    headers: { Accept: 'application/json' }, timeout: '10s', tags: { endpoint: 'api_health' },
  });
  let body = {};
  try { body = response.json(); } catch (_) { body = {}; }
  check(response, {
    'health endpoint returns HTTP 200': (r) => r.status === 200,
    'health response reports status ok': () => body.status === 'ok',
    'health response includes database status': () => typeof body.databaseConnected === 'boolean',
  });
  sleep(1);
}
