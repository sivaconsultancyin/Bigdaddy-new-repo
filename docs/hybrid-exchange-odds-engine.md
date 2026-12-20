# BigDaddy Hybrid Exchange Odds Engine

## Chosen architecture

- Liquidity comes from players and Owner-approved liquidity-provider accounts.
- The platform is not the counterparty to an unmatched player order.
- Back and Lay are separate limit-order sides. A Back order specifies its minimum acceptable odds; a Lay order specifies its maximum acceptable odds.
- Orders cross only when Back minimum odds are less than or equal to Lay maximum odds.
- Matching uses best resting price first, then FIFO sequence priority. Executions use the resting order's price.
- Partial fills are supported. Unmatched portions remain cancellable.
- The existing Player Main Wallet and shared BET_ESCROW wallet remain authoritative. No second wallet is introduced.

## Odds model

The score-driven Cricket fair-value estimate is stored separately from executable prices:

- fair_probability_a
- fair_odds_a
- fair_odds_b
- score_snapshot
- last_score_at
- event_status
- enabled

Fair decimal odds are the reciprocal of estimated win probability. The less-likely / currently losing side therefore has higher indicative fair odds. Executable Back/Lay prices are discovered from actual orders and provider liquidity; fair odds do not fabricate a counterparty or overwrite the order book.

A live Cricket market is suspended if an order arrives after its score snapshot becomes stale (20-second safety threshold). The stale-order attempt commits a suspension event and disables the market; it must receive a fresh score and be deliberately re-enabled before trading resumes. The Owner dashboard includes provider approval, provider-market limits, and market monitoring.

## Database migration

supabase/migrations/20261221090000_hybrid_exchange_engine.sql

Creates:
- exchange_markets
- exchange_liquidity_providers
- exchange_provider_limits
- exchange_orders
- exchange_matches
- exchange_events
- exchange_settlements
- exchange_audit_logs

The migration enables RLS on every exchange table, revokes direct access from PUBLIC, anon, and authenticated, and grants the backend service_role only the table and RPC permissions it needs.

Amounts use numeric(30,2) to match the current rupee/paise wallet representation. Every wallet reserve/refund/payout calls the existing execute_wallet_transfer RPC inside the same PostgreSQL transaction as the exchange mutation.

## Atomic workflows

### Place order
1. Verify market state, selection, price, stake, idempotency key, provider approval, and provider/market limits.
2. Lock the market row and serialize order placement.
3. Reserve Back stake or Lay liability from the user's existing Player Main Wallet into the shared escrow.
4. Match opposite orders with price-time priority and self-match prevention.
5. Persist each match, update both order remainders, write sequenced events and audit records.
6. Return any Lay price-improvement reserve immediately to the Lay user's Main Wallet.
7. Fail closed on stale live Cricket score data.

### Cancel order
- Only the authenticated owner of the order can cancel it.
- Only the unmatched reserve is returned. Matched positions remain live and settle normally.
- Cancellation is serialized against matching on the market row.

### Settle market
- Unmatched order reserves are refunded.
- If the selected outcome wins, the Back user receives the matched stake plus Lay liability; otherwise the Lay user receives both.
- VOID returns each side's own reserve.
- Settlement is market-locked and idempotent.

## Backend APIs

- GET /api/exchange/markets
- POST /api/exchange/markets
- GET /api/exchange/markets/:marketId/book
- GET /api/exchange/markets/:marketId/events?afterSequence=...
- GET /api/exchange/markets/:marketId/orders
- POST /api/exchange/markets/:marketId/orders
- DELETE /api/exchange/orders/:orderId
- PATCH /api/exchange/markets/:marketId/status
- POST /api/exchange/markets/:marketId/settle
- GET /api/exchange/providers
- POST /api/exchange/providers
- PUT /api/exchange/providers/:userId/markets/:marketId

Player identity always comes from the verified JWT, not from request JSON. Owner-only provider, market-control, and settlement routes use role checks. Provider orders are recognized by the database only after Owner approval and market-specific limits are configured.

## Cricket app integration

- When Cricket Admin opens the existing Match Odds market, the backend creates/configures the corresponding exchange market with selection IDs A and B.
- Player Match Odds now reads best Back/Lay quotes from the exchange order book and places orders through the exchange API.
- Existing Bookmaker, Toss, and Fancy markets continue using their existing paths.
- Existing Match Odds virtual-token bet creation is blocked with MATCH_ODDS_USE_HYBRID_EXCHANGE_ENGINE; legacy open bets remain settleable through the legacy settlement path.
- Cricket score updates publish fair-value updates into the exchange market. Admin Match Odds open/close actions configure the exchange market and event phase. The player screen subscribes to market WebSocket events and refreshes the order book; REST snapshot/event-cursor endpoints support reconnect recovery.
- Open Bets distinguishes matched stake from unmatched stake and allows cancellation of only the unmatched amount.

## Verification and rollout

The PR adds deterministic matching tests for:
- correct Back/Lay crossing direction;
- best price and FIFO priority;
- partial fills and paise-safe reserve allocation;
- self-match prevention;
- Lay price improvement;
- cancellation ownership;
- matched settlement and void refunds.

Static migration/API tests cover RLS, grants, atomic wallet RPC usage, provider approval/limits, stale-score suspension, durable event sequence, and JWT-derived player identity.

Rollout gate: keep this PR in draft until GitHub CI passes and the SQL migration is applied and integration-tested on a separate test Supabase project. Do not apply this migration to the production Supabase project or deploy the Render production service as part of the code-review step. Validate wallet reconciliation and recovery tests before enabling real player traffic.
