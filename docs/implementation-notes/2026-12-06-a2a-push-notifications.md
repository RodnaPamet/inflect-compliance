# 2026-12-06 — A2A push notifications (#6123, PR 2 of 2)

**Commit:** `feat(a2a): push a pinned peer its task's status changes (#6123)`

## Design

```
admin (register key) ── PATCH peer { pushUrl } ── checkWebhookUrl ──► PeerAgent.pushUrl
                                                                     (the ONE destination)
peer ── tasks/pushNotificationConfig/set ─┐
peer ── message/send|stream + config ─────┤ url === PeerAgent.pushUrl? else PUSH_URL_NOT_ON_FILE
                                          ▼
                        setA2aPushSubscription ──► A2aPushSubscription (notificationToken encrypted)
                                          └──────► A2aPushDelivery (status the run is in now)

WorkflowRun UPDATE OF status ── trigger workflow_run_a2a_push (SECURITY DEFINER) ──► A2aPushDelivery

every minute: a2a-push-delivery ── deliverDueA2aPushes
    per due row: same peer's task? URL unchanged? not killed? admitted? origin? key?
      └─ body = guardedTask(taskFor(run, status))      (what tasks/get says, egress-guarded)
      └─ RESULT receipt over the bytes, relatesTo = the TASK that subscribed, kept OUTBOUND
      └─ sendA2aPushNotification ── wirePost (https, safeFetch, secret scan)
      └─ 2xx: deliveredAt · else attempts+1, back-off 1 min / 5 min, FAILED after 3
    prune settled rows older than 7 days
```

The peer card's `capabilities` move to `{ streaming: true, pushNotifications: true }`
in this PR, both at once, and it gains `supportsAuthenticatedExtendedCard: true`:
the extended card (#6124) is folded into this PR so the pinned card changes once.

```
peer ── agent/getAuthenticatedExtendedCard ──► public peer card
          + skills: the workflows its credential admits
          + x-inflect-peer: { inboundMessagesPerHour, pushUrl }
        signed as an answer (RESULT receipt), never pinned
```

## Files

| File | Role |
| --- | --- |
| `prisma/schema/agentic.prisma`, `auth.prisma` | `PeerAgent.pushUrl`, `A2aPushSubscription`, `A2aPushDelivery` |
| `prisma/migrations/20261206130000_a2a_peer_push` | Columns, tables, the enqueue trigger, RLS, grants, the widened `PeerAgentMessage_kind_shape` |
| `src/app-layer/usecases/a2a-push.ts` | Subscribe, list, delete, and the delivery sweep |
| `src/app-layer/jobs/a2a-push-delivery.ts` + registry, types, schedules | The every-minute job |
| `src/lib/agentic/a2a/client.ts` | `sendA2aPushNotification`, beside the message send, over the one wire |
| `src/lib/agentic/a2a/protocol.ts` | Parses the four push methods and a send's push configuration |
| `src/app-layer/usecases/a2a-inbound.ts` | The push methods on the peer path; refusals on the host path; `guardedTask` holds the one egress scan |
| `src/app-layer/usecases/peer-agents.ts` | `pushUrl` on the peer update, validated, audited by origin only |
| `src/lib/agentic/a2a/own-card.ts` | Peer card declares streaming and push |
| `agents/peers/[peerId]/PeerDetailClient.tsx` | The push URL card |

## Decisions

- **The peer's token is stored as `notificationToken`, never `token`.** The
  encryption extension encrypts a field NAME on every model outside the
  manifest, so adding `token` to it encrypted `VerificationToken.token`,
  `TenantInvite.token` and `OrgInvite.token`: every SSO hand-off and every
  invitation became unredeemable. The integration shards caught it; the new
  guardrail `encrypted-field-name-lookup-collision` now fails before them, on
  any manifest name that names an id, unique or index column of another model.
- **One URL per peer, set by a person** (owner decision 2026-12-06). A peer's
  configuration must name exactly the saved URL, checked before a run starts,
  and again before every send: a URL changed since gives the push up
  `PUSH_URL_CHANGED` rather than dialling either address.
- **A trigger writes the outbox** (owner decision 2026-12-06), so no code path
  that moves a run's status can forget a push. It is `SECURITY DEFINER` because
  it runs under whichever role moved the run and must see the subscription
  under `FORCE ROW LEVEL SECURITY`; it inserts only for the subscription whose
  `runId` and `tenantId` match the row that fired it.
- **Subscribing queues the current status.** A static run started by
  `message/send` usually ends inside the request, before the subscription row
  exists; without this the peer would never hear how it ended.
- **Signed like an answer.** A push is a RESULT receipt answering the task
  that set the subscription, kept as an OUTBOUND `PeerAgentMessage`, so a push
  is evidence exactly as a `tasks/get` answer is.
- **The token is the peer's, not ours.** Encrypted at rest, echoed in
  `X-A2A-Notification-Token`, never returned by `get` or `list`. A configuration
  asking Inflect to authenticate to the receiver is refused: we hold no
  credential for another organisation's endpoint.
- **The audit row names the push URL's origin only.** A receiver may put a
  secret in the path or query, and an audit row streams to the tenant's SIEM.
- **Three attempts, then given up.** Each row keeps its own attempts and
  back-off, so the queue job itself is one attempt: a queue retry would only
  resend the batch seconds early.
- **The extended card rides with push** (owner decision 2026-12-06). Its card
  field changes the pinned peer card, so shipping it separately would have
  meant a second re-approval of every connection. It shows the peer only what
  it may already use, and is unsigned as a card because the receipt covers it.
- **A host consumer gets no push.** Its card says `pushNotifications: false`,
  and the spec's `PushNotificationNotSupportedError` answers its push methods.
- **The card's JWS rides with push too** (owner decision 2026-12-06, for the
  same reason). Every served card carries `signatures`: alg EdDSA, `kid` the
  fingerprint, `jwk` in the protected header, over the RFC 8785 form of the
  card without `signatures`, by the workspace key. `canonicalJson` already is
  RFC 8785 for a card's values (a test holds it to the RFC's own examples), so
  there is still one canonicalisation. `x-inflect-signature` leaves both
  signature members out and the JWS covers it, so neither depends on the
  other. The signing goes through the signature module (PK-17), so the
  cryptography inventory gains no site; its PK-05 row names the JWS.
