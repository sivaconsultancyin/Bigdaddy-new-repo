# Bigdaddy API load test

This first test exercises only GET /api/health. It does not log in, create users,
place bets, debit wallets, settle rounds, or modify database records.

## Run

1. Deploy this branch to an isolated test backend with a test database.
2. Open GitHub Actions, select API Load Test, then Run workflow.
3. Enter the isolated test backend HTTPS URL.
4. Start with 10 VUs for 30 seconds. Increase gradually only after reviewing
   Render and database health.
5. Download the api-load-test-summary artifact.

The workflow rejects the currently configured production frontend and backend
hosts. Do not point load tests at production or use real player accounts.

## Initial pass criteria

- HTTP request failure rate below 1%.
- p95 response time below 1,500 ms.
- Health endpoint returns HTTP 200 and status: ok.

These are initial guardrails, not a capacity certification. A health-endpoint
test does not establish safe capacity for login, betting, wallet transactions,
or game settlement. Those require isolated test users and a disposable database.
