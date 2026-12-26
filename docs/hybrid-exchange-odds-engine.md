# BigDaddy Hybrid Exchange Odds Engine

## Chosen architecture

- Liquidity comes from players and Owner-approved liquidity-provider accounts.
- The platform is not the counterparty to an unmatched player order.
- Back limits are minimum acceptable odds; Lay limits are maximum acceptable odds.
- Orders cross when Back minimum odds are less than or equal to Lay maximum odds.
- An incoming Back consumes the highest available Lay odds first; an incoming Lay consumes the lowest available Back odds first. Equal prices use FIFO sequence priority. Executions use the resting order's price.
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

Fair decimal odds are the reciprocal of estimated win probability. The less-likely / currently losing side therefore has higher indicative fair odds. The book's best Back quote is sourced from available Lay liquidity, and its best Lay quote is sourced from available Back liquidity. Executable Back/Lay prices are discovered from actual orders and provider liquidity; fair odds do not fabricate a counterparty or overwrite the order book.

A live Cricket market is suspended if an order arrives after its score snapshot becomes stale (20-second safety threshold). The stale-order attempt commits a suspension event and disables the market; it must receive a fresh score and be deliberately re-enabled before trading resumes. Terminal match states also suspend the market.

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

All wallet amounts are stored as integer paise in numeric(30,0), matching the existing wallets.balance and execute_wallet_transfer contract. API inputs and player UI display rupees with two decimals; the backend converts them to integer paise before persistence. Lay liability is conservatively rounded up to a whole paise so escrow is never underfunded. Every wallet reserve/refund/payout calls the existing execute_wallet_transfer RPC inside the same PostgreSQL transaction as the exchange mutation.

The migration enables RLS on every exchange table, revokes direct access from PUBLIC, anon, and authenticated, and grants the backend service_role only the table and RPC permissions it needs.

## Atomic workflows

### Place order
1. Verify market state, selection, odds, stake, idempotency key, provider approval, and provider/market limits.
2. Lock the market row and serialize order placement.
3. Reserve Back stake or Lay liability from the user's existing Player Main Wallet into the shared escrow.
4. Match opposite orders with incoming-side price priority, FIFO tie-breaking, and self-match prevention.
5. Persist each match, update both order remainders, write sequenced events and audit records.
6. Return any Lay price-improvement reserve immediately to the Lay user's Main Wallet.
7. Fail closed on stale live Cricket score data or terminal match status.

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

Player identity always comes from the verified JWT, not from request JSON. Owner-only provider, market-control, and settlement routes use role checks. Provider orders are recognized by the database only after Owner approval and market-specific limits are configured. Approved provider accounts continue using their existing Player Main Wallet.

## Cricket app integration

- When Cricket Admin opens the existing Match Odds market, the backend creates/configures the corresponding exchange market with selection IDs A and B and the current event phase.
- Player Match Odds reads executable Back/Lay quotes from opposite-side order-book liquidity and places limit orders through the exchange API.
- When no counterparty quote exists, the player can place an editable limit order at indicative fair odds (or a neutral starting limit); the unmatched order waits for another player/provider and can be cancelled.
- Existing Bookmaker, Toss, and Fancy markets continue using their existing paths.
- Existing Match Odds virtual-token bet creation is blocked with MATCH_ODDS_USE_HYBRID_EXCHANGE_ENGINE; legacy open bets remain settleable through the legacy settlement path.
- Cricket score updates publish fair-value updates into the exchange market. The player screen subscribes to market WebSocket events and refreshes the order book; REST snapshot/event-cursor endpoints support reconnect recovery.
- Open Bets distinguishes matched stake from unmatched stake, uses actual matched lay liability for P/L, and allows cancellation of only the unmatched amount.

## Verification and rollout

The PR adds deterministic matching tests for:
- correct Back-minimum / Lay-maximum crossing;
- best executable price and FIFO priority for both incoming sides;
- partial fills and paise-safe reserve allocation;
- self-match prevention;
- Lay price improvement;
- cancellation ownership;
- matched settlement and VOID refunds.

Static migration/API tests cover integer-paise wallet contracts, RLS, grants, atomic wallet RPC usage, provider approval/limits, stale-score suspension, terminal event suspension, durable event sequence, JWT-derived player identity, and Owner/player UI integration.

## Validation completed

- GitHub Web CI passed, including the isolated PostgreSQL integration job that applies the exchange and wallet migrations and exercises matching, escrow, cancellation, settlement idempotency, concurrency, VOID refunds, and persistence across a fresh connection.
- Android debug APK workflow passed, including frontend build, Android project sync, APK assembly, and artifact upload.
- After explicit user authorization, the migration was also applied to the user's connected active Supabase project. Hosted smoke tests verified Back/Lay matching, FILLED order states, duplicate order idempotency, unmatched cancellation, settlement, settlement retry idempotency, RLS, and service-role-only execution. All synthetic smoke-test rows were rolled back and verified absent afterward.
- Hosted smoke tests do not replace a full end-to-end test through a deployed Render backend and the real Android client.

## Remaining rollout gate

Do not enable player traffic until the backend branch is deployed intentionally and end-to-end checks confirm authenticated order placement, wallet balance/reserved-balance reconciliation, WebSocket delivery/reconnect, provider limits, market suspension on stale scores, settlement/refunds, and restart recovery. Render production deployment and PR merge are separate release actions and are not performed by CI.
