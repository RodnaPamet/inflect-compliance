# 2026-12-18 — The PM module's change-notice collector and transaction door (F2c)

## Design

Islestone's live views read again when a change notice says something they
show changed (its 4.3a). The module map moves that core forward to F2, so
every later writer records its notices as it lands instead of being
retrofitted in A28.

```
usecase ──runInPmContext──► runInTenantContext (Platform, unchanged)
              │                  └── callback(tx) ── repository write
              │                                       └── recordNotice(tx, …)
              ├── before the commit: resolveCollectedNotices (rows → notices)
              └── after the commit:  coalesce → rate → publishChangeNotices
                                     → deferred work
```

## Files

| File | Role |
|---|---|
| `src/lib/pm/live/notice-schema.ts` | The strict notice schema, client-safe |
| `src/lib/pm/live/notice-rate.ts` | The per-workspace token bucket |
| `src/lib/pm/live/publish.ts` | The channel and the one publish function |
| `src/lib/pm/live/collector.ts` | Recording, row resolution, coalescing, deferred work |
| `src/lib/pm/live/metrics.ts` | `pm.live.notices` |
| `src/lib/pm/db-context.ts` | `runInPmContext`, `runInPmReadContext` |
| `tests/guards/pm-change-notice-seams.test.ts` | One publisher; the module's transaction door |

## Decisions

- **The collector rides the module's own wrappers.** Islestone bound it inside
  `runInTenantContext`. Here that function serves every legacy subsystem, so
  the module wraps it instead; a guard keeps the module's code on the wrappers.
- **The collector knows no table.** Islestone's resolved work items and
  projects by SQL inside the collector. Here every repository supplies a
  `RowResolver` for its rows, so the module's SQL (qualified `pm."…"`) stays
  in its repositories and this file is complete before A1.
- **A write through no module transaction publishes nothing.** Islestone
  published an autocommit write's complete notices at once. The module never
  writes outside its wrappers, so such a write is counted `unbound` instead.
- **The channel prefix is `pm:notices:`.** Nothing else on the Redis instance
  shares it; the stream that listens on it is F2d's.
