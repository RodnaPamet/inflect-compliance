# 2026-12-18 — The PM module's change-notice stream (F2d)

## Design

The last part of F2: the browser's side of F2c's notices.

```
route GET /api/t/:slug/pm/change-notices
  └── openChangeNoticeStream (gate, pm.view, a person, a session) → viewer
  └── caps → 429, else sseResponse
        └── hub.attach: one Redis subscriber per process (pm:notices:*)
              ├── deliver: noticeReaches(notice, viewer) → `notice` event
              ├── access notice for the person → end `access`
              ├── every 60 s: re-check per workspace → end `access` / `changed`
              └── after 15 min → end `renew`
shutdown stage 3e → registered closers → end `restart`
```

## Files

| File | Role |
|---|---|
| `src/app/api/t/[tenantSlug]/pm/change-notices/route.ts` | The stream route |
| `src/app-layer/usecases/pm/change-notice-stream.ts` | Opening, the re-check |
| `src/app-layer/usecases/pm/change-notice-hub.ts` | The subscriber, fan-out, timers |
| `src/lib/pm/live/notice-filter.ts` | `noticeReaches` on the module's keys |
| `src/lib/pm/live/notice-subscriber.ts` | The Redis pattern subscription |
| `src/lib/pm/live/open-notice-streams.ts` | The registry and caps; registers the shutdown closer |
| `src/lib/pm/live/sse-response.ts` | The SSE response |
| `src/lib/observability/stream-shutdown-registry.ts` | Closers modules register for the shutdown |
| `src/lib/observability/shutdown.ts` | Stage 3e calls them |

## Decisions

- **No per-minute session re-check; a 15-minute renewal instead.** Islestone
  re-read each stream's sign-in session every minute. Here the one
  statement that reads several sessions would belong in
  `src/lib/security/session-tracker.ts`, and a read of `UserSession` through
  the module's tenant context can miss a row whose workspace is another.
  A notice carries ids and nothing else, and every re-read the client makes
  goes through the API, which refuses a revoked session; so a revoked session
  hears at most 15 minutes of content-free hints. Membership, the module
  grant and the module keys are re-checked every minute.
- **A registry for module stream closers.** Platform's shutdown may not import
  a module's code, so it calls the closers modules register, guarded per
  closer, in one stage beside the named ones.
- **The viewer holds only the keys that decide a notice.** A change to any
  other key does not end a stream; one that changes what the person may hear
  ends it with `changed`, and the client reconnects with a new viewer.
- **Every role sees every live project.** The module's project visibility
  policy arrives with projects (A2); until project grants exist it is `ALL`.
