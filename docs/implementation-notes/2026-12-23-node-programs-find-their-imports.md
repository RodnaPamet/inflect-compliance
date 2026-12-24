# 2026-12-23 — The gRPC listener starts again, and every such program is checked

**Commit:** `fix(a2a): the gRPC listener starts again, and every program built beside it is checked for imports Node cannot find`

## Design

`dist/a2a-grpc.mjs` is one of 18 programs `scripts/build-worker.mjs` bundles for
Node to run directly. Our own code is inlined and every package stays an import
that Node looks up when the program runs. This one is the door for A2A host
consumers, clients a workspace has registered, that call over gRPC.

#6684 gave the listener the per-address limit the HTTP doors have, with helpers
from `rate-limit-middleware.ts`. That module imports `next/server` for its 429
response. Next.js publishes no `exports` map and the file is `server.js`, so
Node's ESM resolver finds nothing. The process exited 1 on every start from the
first image that carried the change (23 December, 01:01 UTC), and the container
restarted in a loop. Type checking, the listener's unit tests and the bundle
itself were all green, because TypeScript and Jest resolve `next/server` and
esbuild leaves it alone.

```
grpc-server.ts ──▶ rate-limit.ts          the counter and the preset
               └─▶ rate-limit-key.ts      the key, and when nobody is counted
rate-limit-middleware.ts ──▶ both, and re-exports them for route handlers
                         └─▶ next/server  the 429 response
```

The limit is unchanged: same scope, same budget, same key.

## Files

| File | Role |
|---|---|
| `src/lib/security/rate-limit-key.ts` | `buildRateLimitKey` and `isRateLimitBypassed`, moved here unchanged |
| `src/lib/security/rate-limit-middleware.ts` | imports and re-exports both |
| `src/lib/agentic/a2a/grpc-server.ts` | takes its four names from the two modules without a web framework |
| `tests/helpers/node-bundle-imports.mjs` | bundles a program in memory and asks Node about each import left in it |
| `tests/guards/node-bundles-resolve-their-imports.test.ts` | asks that of every program the build script builds |

## Decisions

- **Two small modules, not `next/server.js`.** Naming the file would make the
  import load, and leave a listener that needs the web framework in memory to
  count a caller.
- **The guard asks Node in a separate process.** Jest replaces the resolver and
  finds `next/server`, which is why no unit test could have caught this.
- **It judges the bundle's remaining imports, not the source's.** A type-only or
  unused import is dropped by the bundler and is no fault.
- **It also refuses what the production image leaves out:** a package the lock
  file marks as development only, and the workspace link the Dockerfile removes.
  Both resolve in a checkout and not in the image. It refuses a file Node finds
  and does not run, too, such as a stylesheet.
- **The memory limit is not changed here, and it is too tight.** Measured under
  the container's own limit (384 MB, heap 288) on Node 24.23, the listener holds
  280 to 300 MB once started and about 330 to 350 MB in use, with no growth over
  300 calls. Start-up plus the first call that reaches the database peaked at
  366, 378 and 384 MB in three runs, and in a fourth the kernel killed it on
  that call. With room, the peak was 393 MB. Raising the limit is a change to
  `deploy/docker-compose.prod.yml` and needs a `VM apply`, so it is its own
  change.
- **It does not start the programs.** Starting the listener in CI would also
  catch a fault past its imports. It needs a production-shaped environment, so
  it is left as a possible next step rather than added to this fix.
