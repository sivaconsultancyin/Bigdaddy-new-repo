# Supabase Auth migration plan (PR #309)

## Goal

Move BigDaddy sign-in and API session tokens from the custom JWT/password verifier to Supabase Auth without changing the existing BigDaddy user IDs, role hierarchy, referral ownership, wallet ownership, or financial records.

This document is the implementation contract for the migration. It does not enable Supabase Auth in production by itself.

## Current behavior confirmed on the PR branch

- `POST /api/auth/login` looks up a BigDaddy user by username, verifies `passwordHash` with bcrypt, and issues a seven-day JWT signed with the backend secret.
- `authenticateJWT` delegates token verification to the wallet service.
- The browser stores the backend token under `bigdaddy_auth_token`.
- User creation and referral registration write BigDaddy user records with bcrypt password hashes.
- BigDaddy user IDs are application identifiers and must remain unchanged. Wallets, bets, ledger rows, referrals, and audit records reference those IDs.

## Target architecture

1. Supabase Auth owns password verification, access tokens, refresh tokens, and sessions.
2. BigDaddy's existing `public.users` records remain the authorization/profile source during the migration. Existing application user IDs remain primary IDs.
3. A private mapping binds each BigDaddy user ID to one Supabase Auth UUID. Never assume the two IDs are equal.
4. Supabase JWTs carry only the minimum BigDaddy claims needed by the API: application user ID and role. Claims must be sourced from trusted server-controlled app metadata/custom access-token hook, never user-editable metadata.
5. Backend middleware verifies Supabase JWT signatures locally using the project's JWKS and validates issuer, audience, expiry, subject, and allowed role. Do not call Supabase `getUser()` for every API request; that would add a network request per protected API call.
6. Existing wallet, bet placement, settlement, and ledger RPCs remain unchanged.

## Existing-account migration

Do not bulk-copy the current bcrypt hashes into undocumented Auth internals, and do not reset all passwords.

Use a controlled first-login migration:
- Resolve username to the existing BigDaddy user record.
- If a mapping exists, authenticate with Supabase Auth.
- If no mapping exists, verify the submitted password against the existing bcrypt hash on the backend. Only after successful verification, create the Supabase Auth identity with that same submitted password, attach trusted BigDaddy app metadata, and persist the mapping.
- Return a Supabase session only after both identity creation and mapping persistence succeed.
- Make this operation idempotent and handle concurrent first logins with a unique constraint on both BigDaddy user ID and Supabase Auth UUID.
- Never log or persist the submitted password.
- If any step fails, do not silently issue a custom JWT or leave an untracked Auth identity; provide a safe retry/reconciliation path.

This preserves existing usernames/passwords for users who successfully complete their first sign-in after rollout. Password reset and account recovery must use Supabase Auth thereafter.

## New users and password changes

- Admin-created users and referral registrations must create the Supabase Auth identity and BigDaddy profile as one recoverable workflow.
- Preserve the current OWNER > SUPER_ADMIN > ADMIN > PLAYER hierarchy and referral attribution checks.
- Password changes/resets must update Supabase Auth, not only `public.users.password_hash`.
- Owner-created Cricket Admin identities must also be represented in Supabase Auth.
- Disable/deactivate operations must revoke or block Auth access as well as BigDaddy authorization.

## API-call and bandwidth budget

- One Auth password sign-in per login.
- Refresh only when the Supabase SDK/session requires it; avoid refresh loops and duplicate refresh calls.
- Verify JWT locally in backend middleware. No per-request Auth REST lookup and no per-request `public.users` read just to recover role.
- Do not add Supabase Auth calls to wallet/game polling or WebSocket messages.
- Compare Auth requests, REST calls, database calls, and bytes over equivalent windows before/after rollout.

## Required tests before enabling the feature

- Existing bcrypt user first login creates exactly one Auth identity and mapping.
- Subsequent login uses Supabase Auth and does not repeat bcrypt migration.
- Concurrent first login cannot create duplicate identities or mappings.
- Wrong password never creates an Auth identity.
- Disabled users cannot sign in or call protected APIs.
- Tampered, expired, wrong-issuer, wrong-audience, and wrong-project JWTs are rejected.
- App role claims cannot be escalated through user metadata or request payloads.
- User creation, referral registration, Cricket Admin creation, password reset, and logout/session expiry work.
- Wallet/bet/settlement integration tests remain unchanged and pass.
- Browser refresh/reload restores the Supabase session without an extra `/auth/me` round trip where possible.

## Rollout and safety

- Keep the feature disabled until Supabase Auth configuration, secrets, mapping migration, JWT verification, and all tests are ready.
- Do not delete or overwrite existing password hashes during the observation period.
- Do not change wallet IDs, BigDaddy user IDs, balances, bets, ledger entries, or settlement functions.
- Roll out behind an explicit server feature flag. A rollback must not invalidate already-created Supabase identities or financial data.
- This PR remains unmerged and undeployed until reviewed and explicitly approved.
