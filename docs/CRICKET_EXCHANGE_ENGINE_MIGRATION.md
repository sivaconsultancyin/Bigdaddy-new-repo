# BigDaddy integration plan: Cricket Exchange Engine hosted by Cricket API

## Architecture decision
The entire cricket exchange pricing/market engine is owned by `sivaconsultancyin/cricket-api` PR #80. This repository is the authenticated player, wallet and bet-accounting client. It must not independently calculate cricket odds or poll Cricket API.

## Required player flow
1. BigDaddy displays the latest signed market/odds state received from Cricket API.
2. Player submits a bet in BigDaddy.
3. BigDaddy authenticates the player and sends one bet-intent POST to Cricket API with match, market, selection, side, stake, displayed quote version and idempotency key.
4. Cricket API validates the current market, quote, liquidity and exposure and returns an authoritative accept/reject decision plus a short-lived signed decision token.
5. BigDaddy verifies the decision token and atomically performs wallet debit/reserve, bet persistence and ledger write in integer paise. If the decision is rejected or wallet accounting fails, it must not leave a debit or accepted bet orphaned.
6. Cricket API pushes subsequent bet/market/settlement lifecycle events to BigDaddy through signed incremental webhooks. BigDaddy performs payout/refund and ledger operations idempotently.

## BigDaddy responsibilities
- Signed webhook receiver, HMAC validation, timestamp/replay protection, per-match sequence and event idempotency.
- Compact transient cache for current Cricket API fixture, score and market/odds state; reconnect bootstrap and incremental updates.
- Player-facing Match Odds / Back / Lay UI driven by received market state.
- Bet-intent POST client with strict timeout, idempotency, quote-version validation and fail-closed behavior.
- Existing Main Wallet, atomic wallet RPC, bet records, ledger, refunds and payout; never create a second cricket wallet.
- Minimal durable references for accepted bets, settlement and audit. Do not persist each score/odds tick to Supabase.

## Liquidity custody decision
- Reuse the existing BigDaddy Approved Liquidity Provider wallets as the only funding source; do not create parallel provider wallets in Cricket API.
- BigDaddy remains the financial source of truth for provider balances and player balances.
- Cricket API owns provider eligibility selection, quote generation, order matching, market exposure calculation and market suspension. It requests a bounded reservation through a signed internal POST to BigDaddy; it never reads provider wallet balances directly.
- BigDaddy must atomically validate provider approval, per-order and per-market limits and available wallet balance, then reserve collateral using an idempotency key and return only the reservation reference and approved amount.
- The internal endpoints are `POST /api/exchange/internal/cricket/liquidity/reserve` and `POST /api/exchange/internal/cricket/liquidity/release`. Both require HMAC-SHA256 over `timestamp + '.' + JSON.stringify(body)`, a five-minute timestamp window and the shared `CRICKET_API_SHARED_SECRET`. Configure the same high-entropy secret in both services; never commit its value. A reservation must be releasable/settleable idempotently.
- Cricket API must not publish executable liquidity until BigDaddy confirms the reservation. If BigDaddy is unavailable, reject/suspend; never synthesize liquidity.
- The exact wallet/escrow transaction and reconciliation path must be implemented against the existing provider-wallet schema/RPCs after verifying their atomicity. Do not approximate it with separate balance reads and writes.

## Migration from existing implementation
The current default branch contains a BigDaddy-owned cricket odds/pricing path and exchange/order-book functionality. The migration must explicitly identify and remove/disable BigDaddy as an independent cricket odds authority, replacing it with Cricket API contract consumption. Preserve wallet safety, paise arithmetic, player authentication, ledger, audit, idempotency and any exchange functionality used by non-cricket sports. Do not silently break legacy open bets; define a compatibility/settlement path and test it before switching traffic.

## Bandwidth requirements
- No BigDaddy GET polling to Cricket API.
- One bet-intent POST only when a player submits a bet; no periodic POST quote checks.
- Cricket API -> BigDaddy signed webhook contains only changed fields and monotonic sequence/version. Coalesce superseded market snapshots.
- No full scorecard or odds-history writes to Supabase. Store bets, wallet ledger and minimal settlement/audit references only.
- Record request counts and payload bytes in tests/metrics.

## Required tests
- HMAC/timestamp/replay validation, event deduplication and sequence ordering/gap recovery.
- Market/odds cache bootstrap and incremental update behavior.
- Player UI quote-version and stale-market handling.
- Bet POST accepted/rejected, timeout/unknown outcome reconciliation and idempotency.
- Atomic integer-paise wallet debit/refund, no double debit, no orphaned bet.
- Settlement/payout/refund idempotency and legacy-open-bet compatibility.
- Assert no Cricket API GET polling and no Supabase score/odds snapshot persistence.

## Coordination
Continue all BigDaddy changes in existing PR #329, coordinated with Cricket API PR #80. Both PRs remain draft/unmerged until both sides' contract and end-to-end tests pass.

## Work started in PR #329
- Guarded the generic BigDaddy exchange order-placement route so it cannot continue placing orders into the legacy Supabase-owned cricket order book during migration (`CRICKET_EXCHANGE_ENGINE_MIGRATION_IN_PROGRESS`).
- Disabled manual BigDaddy Match Odds price configuration (`CRICKET_EXCHANGE_ENGINE_OWNS_MATCH_ODDS`).
- Added regression assertions that the legacy order-placement RPC is not reached before migration completion.
- This is a temporary fail-closed migration gate, not the final player bet flow. It remains in place until the signed Cricket API validation + BigDaddy atomic wallet/provider reservation path is wired and tested.


## Provider collateral bridge implementation
- BigDaddy exposes signed internal reserve/release POST endpoints; the endpoints do not require a player JWT and do not return wallet balances.
- Cricket API includes a standard-library HTTP client that signs the request and performs POST only. It validates all amounts as positive integer paise.
- The BigDaddy migration checks Approved status, Cricket market status, provider per-order and per-market limits, provider Main Wallet balance, and idempotency under transaction locks. It transfers collateral into the existing shared escrow using the existing atomic wallet transfer function.
- Unused collateral can be released idempotently to the same provider wallet. Matched liability payout/settlement is a separate remaining integration step; do not treat release as matched settlement.

## Player Match Odds request bridge (current PR state)
- The authenticated Player `POST /matches/:matchId/bets` route now sends Match Odds intents to Cricket API using the signed POST client. It requires `CRICKET_API_BASE_URL` and `CRICKET_API_SHARED_SECRET`, plus `marketId`, `quoteVersion`, and `displayedOdds` in the request body.
- The request carries match, selection, side, integer-paise stake, quote version and the caller's idempotency key. A Cricket API rejection is returned as HTTP 409. BigDaddy performs no wallet read or debit for rejected Match Odds intents.
- If Cricket API ever returns accepted before the durable BigDaddy order/escrow commit path is implemented, BigDaddy returns a fail-closed HTTP 503 and does not debit the wallet. This prevents an accepted upstream intent from becoming an untracked player debit.
- Cricket API currently deliberately rejects because executable approved liquidity and the durable acceptance/reservation lifecycle are not complete. Therefore this bridge is contract wiring only, not live betting.
- Next required step: implement the durable accepted-decision lifecycle across Cricket API order reservation and BigDaddy atomic player stake transfer + bet/ledger persistence, with compensation and replay tests before enabling acceptance.


## Automatic approved-provider selection (new)
- Cricket API may omit `providerUserId` when requesting collateral. BigDaddy selects an eligible APPROVED provider with an enabled Cricket market limit, sufficient Main Wallet balance, and remaining market liability, then invokes the existing atomic reservation function.
- Provider selection and the wallet transfer remain inside BigDaddy's database transaction boundary. Cricket API receives the selected provider reference only as reservation metadata; it never reads provider balances.
- If no provider qualifies, or a concurrent reservation consumes the available capacity, the function fails closed. The existing explicit-provider path remains available for controlled workflows.
- This adds provider selection only; it does not yet authorize a player bet or create an executable Cricket API order. The player wallet/bet/ledger atomic commit and Cricket API matching integration remain separate rollout gates.
