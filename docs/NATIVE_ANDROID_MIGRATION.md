# BigDaddy Casino — Existing Architecture & Native Android Migration

## 1. Purpose and migration rule
This document records the architecture found in the existing `main` source and defines the target native Android client. The migration is developed in this single draft PR (#279) on `feature/native-android-compose-foundation`. Do not merge this PR or modify `main` as part of this work unless the owner explicitly requests it.

**Core rule:** replace the Android presentation/client, not the existing business platform. Keep the existing backend as the authority for identity, roles, wallet balances, bets, odds, game outcomes, escrow, settlement, match state and persistence. Do not recreate these rules in Android.

## 2. Existing repository architecture (verified from source)

### Web client
- React 19 + TypeScript + Vite; application entry is `src/main.tsx` and main role-aware shell is `src/App.tsx`.
- Reusable UI, contexts and pages are under `frontend/src/`; shared domain types/constants/utilities are under `shared/`.
- Current web client includes authentication/session context, game state context, player dashboard, profile, deposit, withdrawal, referral, tier and history pages; cricket/football live score views; and role-specific administration panels.
- Existing web UI is retained during migration and remains a reference for behavior and API contracts.

### Backend/API
- Node.js 22 + TypeScript + Express; process entry point is root `server.ts`.
- Routes/services are organized under `backend/src/`. The server mounts authentication, wallet, token request, withdrawal, audit, health-monitor, game, cricket, football and exchange modules.
- JWT authentication and backend role checks protect privileged operations. Roles observed in the app include PLAYER, OWNER, ADMIN, SUPER_ADMIN, CRICKET_ADMIN and FOOTBALL_ADMIN.
- The backend initializes storage and game engines before serving requests, and shuts down engines through lifecycle hooks.

### Casino game engines
- Dedicated backend modules exist for Aviator, Roulette, Dice, Dragon Tiger and Andar Bahar.
- Engines are authoritative server-side components. Their round state, bets, history, durable persistence and settlement must remain backend-controlled.
- Do not add Teen Patti as part of the migration.

### Cricket, football and exchange
- Cricket has its own backend routes and provider/synchronization services, live-score cache, scorecard/probability payload handling, market/odds logic and WebSocket fan-out.
- The configured cricket provider integration includes the existing blacff07 provider adapter and fixture/live-score synchronization code. Keep provider ingestion and match reconciliation on the backend.
- Football has dedicated routes and Supabase-backed match/market/bet operations, including due-match promotion and role-protected market administration.
- The exchange module supports cricket/football markets, order/bet operations and market-scoped realtime events. Preserve the existing contract and settlement rules; do not assume it is identical to fixed-odds match betting.

### Data and persistence
- Shared domain models and money helpers live in `shared/src/`.
- Backend persistence is implemented through `backend/src/db/`, including the storage engine, PostgreSQL adapter and Supabase HTTPS Data API adapter.
- Production Supabase HTTPS access uses server-only credentials (service-role/secret key) from environment variables. These credentials must never be included in the APK or returned to the Android client.
- Persisted domains include users/roles, wallets, transactions, ledger entries, token/withdrawal requests, referral data, game state/rounds/bets, audit/health data and sport markets/matches as applicable.
- Financial values must preserve the existing decimal/paise rules and database atomicity/idempotency. Android only renders server-confirmed balances and results.

### Realtime
- The backend attaches a WebSocket server at `/ws`.
- Existing subscriptions cover casino game state, cricket live scores and exchange market events. Native Android must use lifecycle-aware subscriptions, reconnect safely, resubscribe after reconnect and avoid polling as a substitute for existing push updates.
- Keep message shapes compatible with the current backend.

### Deployment and build
- `render.yaml` defines a Render Node web service for the backend and a separate Render static site for the Vite frontend.
- `Dockerfile` and `docker-compose.yml` provide a containerized combined application path; Docker is a deployment/runtime option, not something that runs inside the APK.
- Existing Capacitor 7 dependencies/configuration and web APK workflows are not removed by this migration.
- Existing Android application identity is `com.bigdaddy.casino`.

## 3. Target Android architecture

### Native presentation
- Kotlin + Jetpack Compose + Material 3 + Navigation Compose.
- A single native Android application with role-aware destinations for Player, Owner, Admin, Cricket Admin and Football Admin.
- The role and permissions come from the authenticated backend session. No client-side role selector and no trusting role claims supplied by the device.
- Shared design system, compact mobile layouts, loading/error/empty states, accessibility and lifecycle-aware state handling.

### Native app layers
1. **Compose UI:** screens and reusable components only.
2. **Navigation/session:** authenticated navigation, role gates, logout and session expiry.
3. **ViewModels/state:** screen state and user actions; no financial/game authority.
4. **Repositories:** typed REST and WebSocket interfaces matching existing backend contracts.
5. **Data/security:** secure session-token storage, network timeouts, TLS, redacted logs and safe reconnect behavior.

### Feature coverage
- Authentication and session recovery.
- Player: dashboard, main wallet, deposit/token requests, withdrawal, profile, history, referral and tiers.
- Casino: Aviator, Dice, Dragon Tiger, Andar Bahar and Roulette.
- Cricket: live/upcoming views, scorecard and market/bet experiences supported by current backend.
- Football: live/upcoming views, markets and bets supported by current backend.
- Owner/Admin: only the existing authorized management, user, wallet/payment, audit and reporting functions.
- Cricket Admin and Football Admin: separate role-scoped operational screens, matching current backend permissions.

## 4. Non-negotiable correctness and security
- Backend remains authoritative for authentication, authorization, wallet arithmetic, ledger writes, odds, bet validation, game results, escrow, settlement, refunds and idempotency.
- Use the existing Main Wallet behavior for cricket as defined by the current product contract; do not invent a second cricket wallet.
- Preserve money precision; do not use floating-point arithmetic for financial calculations.
- Never ship Supabase service-role/secret keys, JWT signing secrets, database credentials or Android signing material inside the APK.
- Store only user session credentials on-device using Android secure storage; never persist privileged backend secrets.
- WebSocket messages are realtime updates, not proof of a financial transaction. Confirm writes through authenticated backend responses.
- Keep the web client, current backend routes, Render deployment and existing Capacitor workflows working while native coverage grows.

## 5. Single-PR implementation plan
All work stays in this PR and branch. Each stage must be implemented, tested and reviewed before moving to the next:
1. **Architecture and contract inventory:** map auth, roles, wallet, game, cricket, football, exchange and WebSocket request/response shapes from source/tests.
2. **Native foundation:** Gradle/Compose build, theme, API configuration, networking and CI APK artifact.
3. **Authentication:** login, session persistence/refresh, logout, expired-session handling and server-derived role.
4. **Player shell:** navigation, main wallet, profile, history, deposit/token requests, withdrawal, referral and tiers.
5. **Casino games:** port each existing game screen and realtime behavior without moving game logic to Android.
6. **Sports:** cricket provider/live-score/scorecard/markets and football matches/markets/bets.
7. **Operations roles:** Owner, Admin, Cricket Admin and Football Admin pages with backend-enforced permissions.
8. **Hardening and release:** reconnect/lifecycle tests, security review, API contract tests, device checks, release signing through CI secrets and APK artifact verification.

## 6. Current implementation status
The current branch contains the Kotlin/Compose foundation, a native login screen, the existing backend login and session-verification integration, Android Keystore-backed encrypted bearer-token storage, and debug-APK CI. Authentication currently supports username/password login, secure session persistence, session restoration through GET /api/auth/me, and sign out. It is **not yet a complete native app**: role-aware navigation, wallet screens, game screens, sports screens, administration screens and production WebSocket integration still need implementation and testing.

## 7. Acceptance criteria
- Debug and release builds compile reproducibly in CI.
- All six existing roles reach only their authorized native destinations.
- Existing backend API contracts and current web app remain compatible.
- Player wallet, bets and settlements match backend-confirmed values exactly.
- Casino and sports realtime subscriptions reconnect/resubscribe without duplicate actions.
- No privileged secrets are present in APK contents or client logs.
- Core flows have automated tests and are verified on a real Android device.
- Work remains in this PR until the owner reviews and explicitly approves merging.


### Implemented milestone: role workspaces and wallet view
- Added native role-specific workspace menus for PLAYER, OWNER, SUPER_ADMIN, ADMIN, CRICKET_ADMIN and FOOTBALL_ADMIN, using the exact role values from `shared/src/types/index.ts`.
- Added authenticated refresh through `GET /api/wallet/my-wallet`; the UI displays the backend-provided balance and reserved balance as strings and does not calculate or mutate balances on-device.
- Player workspace lists casino games (Aviator, Dice, Dragon Tiger, Andar Bahar, Roulette), Cricket, Football, Main Wallet/Activity, Referral and Profile. No Teen Patti entry is introduced.
- Owner workspace lists game management, Cricket Admin/Football Admin management, treasury/reports and audit. Cricket Admin and Football Admin receive separate role workspaces.
- These workspace entries are currently informational placeholders; the feature screens and navigation destinations still need implementation. Wallet refresh and login require real-device/API testing.

### Implemented milestone: native Player Wallet flows
- Verified the backend routes from source: `GET /api/wallet/my-wallet`, `GET /api/wallet/ledger`, `POST /api/requests/create`, `GET /api/requests/list`, `POST /api/withdrawals/create`, and `GET /api/withdrawals/list`.
- Added native Player Wallet, deposit-token request, withdrawal request and activity views in Compose.
- Deposit requests use the backend's positive whole-number amount contract and remain pending for the responsible parent to review.
- Withdrawal requests use the backend's decimal amount contract, require a UPI ID or UPI number, send a per-request Idempotency-Key, and explain that the backend locks the requested amount in escrow.
- Wallet balance and reserved balance are fetched from the authenticated wallet endpoint; the app does not calculate balances or mutate ledger entries locally.
- These screens are wired into the Player workspace. They still require CI build verification and real-device/backend account testing. QR-code upload and request-decision/admin screens are not included in this milestone.


### Implemented milestone: native Player Profile view
- Added a native read-only Player Profile screen using the authenticated session's user object; it displays only profile fields actually present in the backend session response.
- Connected the Player workspace Profile entry to the screen with back navigation.
- Profile editing is intentionally not exposed until the existing backend profile-update route and validation contract are verified. Referral is a separate next feature and its API contract still needs source verification.
- The native build must be rechecked against the latest PR head; this screen has not yet been device-tested.
