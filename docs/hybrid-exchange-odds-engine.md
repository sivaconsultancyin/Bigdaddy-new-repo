# BigDaddy Hybrid Exchange Odds Engine

## Goal
Implement a genuine price-time-priority exchange for supported two-way match markets, with player orders and explicitly approved liquidity-provider orders sharing one market book. Keep fair-value estimates separate from executable exchange prices.

## Product rules
- The live cricket score model estimates Team A win probability; reciprocal probability produces fair odds. A losing/less-likely team therefore receives higher fair odds, but the exchange never fabricates prices to force a preferred outcome.
- Executable Back/Lay prices are discovered from the best available orders. Back and Lay are separate sides of the book; they are not forced to equal one another.
- Players and approved liquidity providers are counterparties. The platform does not silently become the counterparty to unmatched player orders.
- Partial fills are supported. Matching uses best price first, then FIFO time priority.
- Unmatched orders remain open until cancelled, expired, suspended, or matched. Cancellation releases only the unmatched reserved amount.
- Market suspension blocks new orders and matching while preserving a durable audit trail.

## Scope in this PR
1. Audit and reuse the current cricket score-probability engine, existing cricket virtual-token wallet boundary, football market model, authentication roles, and Supabase HTTPS data-access conventions.
2. Add a pure, deterministic exchange matching module with order validation, price-time priority, partial fills, crossing checks, order-book snapshots, cancellation, and deterministic tests.
3. Add persistent exchange schema and atomic database RPCs for order placement, matching, cancellation, market suspension, provider approval/limits, and idempotent settlement. Use NUMERIC values and existing wallet/ledger conventions; do not convert the cricket virtual-token product into real-money betting or create another wallet.
4. Add authenticated API routes for market books, player orders, order cancellation, provider administration, and market controls. Restrict provider operations to Owner; never accept a provider identity or approval flag from an untrusted player request.
5. Publish sequenced order-book and trade events through the existing realtime WebSocket service, with snapshot/reconnect support and no per-client polling loops.
6. Add Owner market/provider/risk visibility endpoints and audit events; enforce per-market stake/liability limits and stale-score suspension.
7. Add tests for FIFO, price priority, partial fills, crossing, cancellation, provider limits, stale feeds, concurrent/idempotent submissions, restart recovery, settlement, and existing cricket virtual-token invariants.
8. Keep Render deployment changes backward-compatible and behind explicit configuration. Do not deploy or mutate production database state from this PR; validate migrations and CI first.

## Safety and invariants
- Exact decimal arithmetic; no binary floating-point money calculations.
- Idempotency keys on all order mutations and settlement operations.
- Database transaction/row locks are authoritative; in-memory order books are rebuildable caches only.
- Every exposed table has RLS; player access is owner-scoped; provider controls are server-authorized.
- No secrets in client code, logs, or migrations.
- Existing non-exchange betting endpoints remain compatible until the exchange path is fully tested and deliberately enabled.
