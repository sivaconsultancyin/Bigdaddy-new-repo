# BigDaddy Native Android Migration

## Goal
Replace the current React/Vite + Capacitor WebView presentation with a Kotlin + Jetpack Compose Android client for Player, Owner, Admin, Cricket Admin and Football Admin. Keep the existing Node/Express backend, Supabase persistence, REST contracts and WebSocket services as the system of record.

## Current repository baseline
- Web client: React 19, Vite, TypeScript under `src/` and `frontend/`.
- Backend: Node.js + Express under `backend/` and `server.ts`.
- Existing Android packaging: Capacitor 7 configuration and APK workflows.
- Existing package identity: `com.bigdaddy.casino`.
- Existing backend API origin used by Android/web build workflow: `https://bigdaddy-casino-backend-6ig0.onrender.com`.

## Native target
- Kotlin + Jetpack Compose, Material 3, Navigation Compose.
- Repository/data layer for REST and authenticated WebSocket access.
- Role-aware navigation driven only by the backend-authenticated user role. Do not expose a client-side role picker or trust a role supplied by the client.
- Keep all wallet arithmetic, bet validation, odds, game outcomes, escrow and settlement on the backend. Android must display server-confirmed values only.
- Never embed Supabase service-role credentials, signing keys, or other server secrets in the APK.

## Migration phases
1. **Foundation (this PR):** isolated Gradle Android project, Compose theme/entry point, API configuration/client boundary, and CI debug APK workflow.
2. **Authentication:** inspect and map existing auth request/response/session contracts; implement secure token storage and refresh/logout.
3. **Shared player shell:** native navigation, wallet summary, profile, history, deposit/withdrawal and notifications.
4. **Games:** port game screens one by one while preserving existing backend contracts and real-time behavior.
5. **Operations roles:** Owner, Admin, Cricket Admin and Football Admin navigation and permissions based on verified server role.
6. **Hardening:** reconnect behavior, lifecycle-aware WebSockets, accessibility, offline/error states, security review and device testing.
7. **Release:** signing via GitHub Actions secrets only, versioning, artifact validation and staged rollout.

## Important scope boundary
This foundation does not claim that the existing React screens have already been ported. It intentionally does not change or remove the existing Capacitor project or APK workflows. The first CI run validates the isolated native project; subsequent PRs will migrate each feature with API contract tests.
