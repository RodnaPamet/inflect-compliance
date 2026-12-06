# 2026-12-06 — The A2A gRPC binding, in its own container (#6124)

**Commit:** see the pull request that closes the gRPC part of #6124.

## Design

```
host consumer ──TLS h2──▶ Caddy (app.inflect.bg)
                            │  /lf.a2a.v1.A2AService/*   (h2c)
                            ▼
                     a2a-grpc :50051   (same image, node dist/a2a-grpc.mjs)
                       decode protobuf → proto3 JSON        (grpc-codec.ts)
                       → JSON-RPC request it means          (grpc-binding.ts)
                       → handleInboundA2a(binding: 'GRPC')  (the one core)
                       ← result / stream / refusal
                       encode strictly; refusal → status + google.rpc.Status
```

The listener holds no rule. The JSON-RPC door, the REST door and this one all
end in `handleInboundA2a`, which refuses every credential but a host
consumer's on REST and gRPC (`BINDING_ADMITS_HOST_CONSUMERS_ONLY`) and speaks
v1.0 only there. `rest-binding.ts` was refactored so both translations share
`a2aRefusalStatus` (the §5.4 mapping and the spec's `ErrorInfo` reasons),
`a2aResultOf` and `a2aStreamResults`.

The contract is the normative proto at tag v1.0.1, vendored byte for byte with
the five `google.api` files it imports, each recorded by git blob sha in
`vendor/a2a-proto/v1.0.1/PROVENANCE.md` and checked offline by a guardrail that
also loads the service through the codec. `google.rpc.Status`/`ErrorInfo` are
written inline (four fields).

## Files

| File | Role |
| --- | --- |
| `src/lib/agentic/a2a/grpc-codec.ts` | Loads the vendored proto; per-RPC protobuf ⇄ proto3 JSON; status details |
| `src/lib/agentic/a2a/grpc-binding.ts` | Call → JSON-RPC request; refusal → gRPC code + status; default port |
| `src/lib/agentic/a2a/grpc-server.ts` | grpc-js server, pass-through serializers, unary and stream handlers |
| `src/lib/agentic/a2a/rest-binding.ts` | Shared refusal/result helpers, now used by both translations |
| `src/app-layer/usecases/a2a-inbound.ts` | `binding: 'GRPC'` joins `'HTTP+JSON'` in the host-only and v1.0-only refusals |
| `src/lib/agentic/a2a/own-card.ts`, `usecases/a2a-agent-card.ts` | The card lists the GRPC interface while `A2A_GRPC_INTERFACE` is on |
| `scripts/a2a-grpc.ts`, `scripts/a2a-grpc-healthcheck.ts` | The process and its healthcheck; bundled by `build-worker.mjs` |
| `vendor/a2a-proto/v1.0.1/` | The contract and its provenance; copied into the image by the Dockerfile |
| `deploy/docker-compose.prod.yml`, `deploy/caddy/Caddyfile` | The `a2a-grpc` service and the h2c route |
| `tests/guards/deploy-compose-canonical.test.ts` | Eleven services; the window check reads measured peaks |

## Decisions

- **Its own container, not the web process** (owner, 2026-12-06). Next.js owns
  the web process's lifecycle and its port; a second listener inside it would
  share its restarts, its memory and its crash. The cost is one more container
  (384m, half a core).
- **Through Caddy, one origin.** The card names the gRPC interface at the same
  origin as the other two, so TLS, the certificate and the hostname are the
  web tier's. Caddy's response compression is excluded on the gRPC paths, and
  `flush_interval -1` keeps streams streaming.
- **The healthcheck is a real call that touches nothing.** `GetTask` with no
  tenant is refused before the core, so a pass proves the codec loaded and the
  handler runs, and no audit row or database read is spent every 30 seconds.
- **The card lists gRPC only by switch.** `A2A_GRPC_INTERFACE` sits beside the
  service in the canonical file; any other deployment (staging, local) serves
  no listener and lists none.
- **The window check moved to measured peaks.** The guard added every standing
  limit inside the parser window, stricter than the owner's window rule; this
  service took that sum 128 MiB over. Its own comment said to replace it with
  the measured peaks rather than shrink a limit to pass. Unmeasured services
  (`tei-embed`, `a2a-grpc`) still count at their limits, and every measured
  figure names its source and must stay below its service's limit.
- **`protobufjs` became a direct dependency.** It was transitive (and an
  override floor); the codec imports it, so it is declared, and the override is
  written `$protobufjs` as undici's is.
- **Strict encode.** protobufjs's `protojson` refuses an answer member the
  proto does not define; that fails the call INTERNAL (logged) rather than
  answering something other than what the core decided.
