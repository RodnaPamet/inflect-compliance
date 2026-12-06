# 2026-12-06 — A2A streaming (#6123, PR 1 of 2)

**Commit:** `feat(a2a): serve message/stream and tasks/resubscribe as SSE (#6123)`

## Design

```
POST /api/a2a/:tenant   { method: "message/stream" | "tasks/resubscribe", … }
        │  (v1.0 host: SendStreamingMessage / SubscribeToTask, aliased)
        ▼
handleInboundA2a ── same admission, quota, replay record and parse as message/send
        │
        ├─ message/stream:   reserve a stream slot ─► startInboundRun ─► open stream
        └─ tasks/resubscribe: own run only ─► reserve a slot ─► open stream
                                            │
                     a2a/stream.ts runA2aStream: every 2 s read run.status
                       status moved? ─► stillAdmitted()? ─► emit(status) ─► SSE event
                       terminal ─► send it and close · 10 min ─► close · keep-alive 15 s
```

`emit` is the caller's: it builds the task exactly as `tasks/get` answers it
(`taskFor`; for a host consumer, the same words as its `tasks/get`), passes it
through `guardedResultBody` (the one egress-guard wrapper every answer now
uses), and for a peer signs a RESULT receipt over the event's exact `data:`
bytes with `keepResultReceipt`, the same function `sign()` uses, so each event
is kept as an OUTBOUND `PeerAgentMessage`. The receipt goes in the SSE `id:`
field, encoded as the response header is (base64url, no newline).

The route sends `res.stream` when set, and passes `req.signal` so a closed
connection ends the loop. Shutdown stage 3d (`closeOpenA2aStreams`) ends every
stream; A2A has no graceful-close message, so the client resubscribes.

## Files

| File | Role |
| --- | --- |
| `src/lib/agentic/a2a/stream.ts` | Slot registry, stream loop, SSE framing, response body |
| `src/app-layer/usecases/a2a-inbound.ts` | Stream openers for both principals; `guardedResultBody`, `keepResultReceipt`, `streamResponse` |
| `src/lib/agentic/a2a/protocol.ts` | Parses the two methods; one union member per method |
| `src/lib/agentic/a2a/receipt.ts` | Receipt may name the two methods |
| `src/lib/agentic/a2a/version.ts` | v1.0 aliases; streaming leaves the refused table |
| `src/lib/agentic/a2a/own-card.ts` | Host-consumer and v1.0 cards declare `streaming: true` |
| `src/app-layer/usecases/a2a-host-consumer-admission.ts` | `skipQuota` for re-admission mid-stream |
| `src/lib/observability/shutdown.ts` | Stage 3d |
| `prisma/migrations/20261206120000_a2a_peer_streaming` | Widens `PeerAgentMessage_kind_shape` |

## Decisions

- **Receipts in the SSE `id:`** (owner decision 2026-12-06). One receipt per
  event, over that event's bytes, so a peer verifies each event as it verifies
  a response header, and the evidence here is one row per event.
- **The peer card is not changed yet** (owner decision 2026-12-06). A pinned
  peer compares the whole card, so flipping `capabilities.streaming` would
  refuse every Inflect-to-Inflect connection until re-approved. It changes once,
  with `pushNotifications`, in PR 2. Peers can stream now; the host-consumer
  and v1.0 cards, which nobody pins, declare it.
- **Every event is a full Task.** The spec allows a Task as a stream event, and
  the owner's rule is "only what `tasks/get` would". A v1.0 event is the Task
  unwrapped, as this build's `SendMessage` answer already is.
- **A change is a change of run status**, not of task state. `RUNNING` →
  `AWAITING_APPROVAL` is `working` both times but the artefact's `runStatus`
  moved, so it is an event. A new proposal with no status change is not; the
  next status change or `tasks/get` reports it.
- **The slot is reserved before the run starts.** A stream refused at its limit
  starts nothing, and a refused run start releases the slot.
- **Re-admission before every event.** A peer's kill and credential are read
  uncached; a host consumer goes through the whole admission again, token
  expiry included, except the hourly quota its request already counted
  against. A refusal ends the stream with nothing more sent.
- **Two streams per principal per process, ten minutes each.** A run parked on
  a person can wait days; a long poll held for that is a held worker. The
  client resubscribes, and its first event is the status as it stands.
