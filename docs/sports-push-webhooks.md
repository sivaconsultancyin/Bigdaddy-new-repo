# Cricket push-only feed

The backend receives signed Cricket webhooks. It does not poll the provider or load sports match catalogs from Supabase.

## Cricket

- Receiver: `POST /api/cricket/providers/blacff07/webhook`
- BigDaddy receiver secret: `CRICKET_BLACFF07_WEBHOOK_SECRET`
- Cricket API sender must use the same secret as `BIGDADDY_WEBHOOK_SECRET`, with `BIGDADDY_WEBHOOK_ENABLED=1` and `BIGDADDY_WEBHOOK_URL` set to the receiver URL.
- The sender's outbox emits `fixture`, `live_score`, and `scorecard` events; fixture events carry an empty `score` object and are handled as fixture-only updates.
- Headers:
  - `x-cricket-timestamp`: Unix seconds
  - `x-cricket-signature`: `sha256=<hex HMAC>`
- Body: JSON object with a base64-encoded `payload` field.
- Signature input: `timestamp + "." + payload`
- HMAC: SHA-256 using the configured secret.
- Maximum accepted clock skew: 5 minutes.

Supported event payloads use the same base64 `payload` envelope emitted by the Cricket API outbox. A fixture event has `event_type: "fixture"`, a `fixture` object, and an empty `score` object; live-score and scorecard events use `event_type: "live_score"` or `"scorecard"` with the same `fixture` plus a populated `score` object.

A batch fixture snapshot is also accepted:

```json
{
  "event_type": "fixtures",
  "payload": {
    "fixtures": [
      {
        "id": "provider-match-id",
        "tournament": "Series",
        "format": "TEST",
        "team_a": "India",
        "team_b": "Australia",
        "match_date": "2026-12-30",
        "start_time": "09:30",
        "venue": "Ground",
        "status": "SCHEDULED"
      }
    ]
  }
}
```

A live-score or scorecard event can contain `payload.fixture` and `payload.score` (or `payload.scorecard`). The score object should include its provider status and score/innings fields. Fixture and score updates are kept in the transient cache and broadcast to Cricket WebSocket subscribers.


## Operational notes

- Provider fixtures, scores, scorecards, and generated odds are not written to Supabase.
- Backend match-list and market GET routes read only the transient cache; they do not issue database GET requests.
- Exchange order-book/history and provider-settlement context reads use service-role POST RPCs (SQL reads inside the RPC), not Supabase REST GET requests.
- Bet placement, wallet accounting, and settlement continue through atomic POST RPCs.
- A process restart clears in-memory match catalogs. Providers must send a full fixture snapshot after reconnect/startup, then incremental updates.
- Legacy Cricket provider-pull endpoints return HTTP 410 with `CRICKET_PROVIDER_PULL_DISABLED`.
