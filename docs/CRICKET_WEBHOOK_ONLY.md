# Cricket webhook-only ingestion

## Runtime contract

- Cricket API runs in Termux on the Android phone and owns Cricbuzz scraping.
- BigDaddy accepts signed fixture, live-score, and scorecard events at
  `POST /api/cricket/providers/blacff07/webhook`.
- BigDaddy never calls the Cricket API. Provider-pull compatibility endpoints
  return HTTP 410, and the server has no provider polling scheduler.
- Supabase stores only event IDs, per-match sequence cursors, fixture metadata,
  and the existing player match/bet references. It does not store score
  snapshots or scorecards.

## Required Render environment

- `CRICKET_BLACFF07_WEBHOOK_SECRET`: same long random secret as Termux.
- Existing Supabase HTTPS service-role configuration must be available so the
  receiver can claim and complete idempotency events.

## Migration

Apply `20261226100000_cricket_provider_webhook_idempotency.sql` before
starting the Termux webhook sender. It creates:
- `cricket_provider_webhook_events`: event ID, event type, hash, status and
  processing metadata only (no score body).
- `cricket_provider_webhook_cursors`: last completed sequence and a short
  per-match processing lease.
- RPC functions to claim, complete, and fail events atomically.

## Event processing

The sender includes `event_id`, `sequence`, `event_type`, `match_id`,
`fixture`, and `score` inside its HMAC-signed envelope. The receiver checks
the timestamp and signature, claims one event per match, persists fixture
metadata or updates the transient score cache, then completes the event. A
failed event is released for retry; a processed duplicate is acknowledged
without broadcasting again; stale sequence numbers are ignored.
