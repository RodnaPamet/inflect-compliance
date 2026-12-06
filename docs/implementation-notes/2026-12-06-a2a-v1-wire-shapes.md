# 2026-12-06 — A2A v1.0 host answers and requests in v1.0's shapes (#6149)

## Design

`A2A-Version: 1.0` (#3866) gave a host consumer v1.0's method names and task
states, but its answers stayed in the v0.3 shape: a `kind` on the task, the
message and each part, roles `agent`, parts `{ kind, text }`, and a bare task
where v1.0's `SendMessageResponse` / `StreamResponse` are a oneof `{ task }`. A
request had to be v0.3-shaped too. A strict protobuf-JSON client rejects
unknown fields, so a conformant v1.0 client could not read our answers or send
us a message.

One pure module, `src/lib/agentic/a2a/v1-wire.ts`, translates at the edge and
only for a caller that negotiated v1.0:

- in: `parseA2aInboundRequest(body, V1_METHOD_ALIASES, { tenant })` reads a v1.0
  message, configuration and `tenant` into the v0.3 parameters the strict
  schemas validate;
- out: the host path's `answer` and stream `emit` pass a shape to
  `guardedResultBody`, applied after `guardedTask`, so the guard sees exactly
  what it saw before and the projection only relabels what it let leave.

## Files

| File | Role |
| --- | --- |
| `src/lib/agentic/a2a/v1-wire.ts` | The translations, both directions |
| `src/lib/agentic/a2a/protocol.ts` | The parser's optional `v1` argument |
| `src/app-layer/usecases/a2a-inbound.ts` | The host path passes it, and shapes its answers |

## Decisions

- **The stored body is untouched.** `HostConsumerMessage` keeps the exact bytes
  received; only the parsed parameters are translated, as the method alias
  already was.
- **A v0.3-shaped message is still accepted under v1.0.** A message carrying
  `kind` is passed through, so a v1.0 caller written against the earlier
  lenient behaviour keeps working.
- **`tenant` must be this workspace.** The spec says it must match the
  interface's; a request naming another is invalid parameters, never routed.
- **Peers are untouched.** They speak v0.3, and their answers are signed over
  their exact bytes.
- **The HTTP+JSON binding (#6124) reuses this module**, as spec §5.1 requires
  equivalent results across bindings.
