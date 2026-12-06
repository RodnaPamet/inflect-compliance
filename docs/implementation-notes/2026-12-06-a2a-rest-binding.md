# 2026-12-06 — The A2A HTTP+JSON (REST) binding (#6124)

## Design

A2A v1.0 §11 defines a REST binding: the JSON-RPC operations as resources, with
`google.rpc.Status` errors and SSE streams. It is a second door to the same
endpoint, so it is built as a translation with no rules of its own:

```
REST request ──restToJsonRpc──▶ v1.0 JSON-RPC body ──handleInboundA2a(binding: HTTP+JSON)──▶ answer
                                                                                               │
REST answer  ◀──restAnswer / restEventStream──────────────────────────────────────────────────┘
```

The core does every check exactly as at the JSON-RPC endpoint. The binding adds
two refusals to the core, not the route: any credential but a host consumer's
(`BINDING_ADMITS_HOST_CONSUMERS_ONLY`), and any version but 1.0.

## Files

| File | Role |
| --- | --- |
| `src/lib/agentic/a2a/rest-binding.ts` | The pure translation, both ways |
| `src/app/api/a2a/[tenantSlug]/rest/[...path]/route.ts` | GET/POST/DELETE: read, translate, call the core |
| `src/app-layer/usecases/a2a-inbound.ts` | `binding`, and the two refusals it makes |
| `src/lib/agentic/a2a/own-card.ts` | The v1.0 card lists the `HTTP+JSON` interface |

## Decisions

- **Host consumers only** (owner decision 2026-12-06). A pinned peer's receipt
  covers the exact JSON-RPC body; a `GET` has none, so admitting peers would
  have needed a second signed contract. Only the v1.0 card lists the interface.
- **The route table comes from the proto.** The unit test reads every
  `google.api.http` path, plain and `/{tenant}/`, and requires each to translate
  to its RPC. Operations a host consumer may not use (list, cancel, push, the
  extended card) are translated and refused by the core with the spec's error,
  so there is one place that decides.
- **A POST body goes in as received**, so `HostConsumerMessage` keeps the
  caller's bytes. It must parse as one JSON value first: spliced unparsed, a body
  could add members to the envelope, and JSON keeps the last of a repeated name.
- **Replay stays what it was.** A send uses a fixed request id, so the same body
  under the same token is still a replay; each read takes a fresh id, because
  polling `GET /tasks/{id}` is how REST asks again.
- **Errors.** A refusal that is one of the spec's errors gets §5.4's status and
  an `ErrorInfo` naming it; every other refusal keeps the core's status and says
  only "Refused.", as the JSON-RPC endpoint does (pinning rule 7).
- **Answers are v1.0's shapes** through #6149's projection, so REST and JSON-RPC
  return the same thing (§5.1).
