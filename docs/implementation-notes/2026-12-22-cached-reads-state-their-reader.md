# 2026-12-22 — Cached reads state their reader

**Commit:** `fix(security): cached reads run the reader's check and key on the rows they may see`

## Design

A cache hit skips the usecase. Two things that decide who sees what live
behind it: the usecase's read assertion, and the row-level security of its
queries, which binds the readable modules and the person per transaction. So
a read that may be served from the cache has to state both itself, and the
two helpers used outside a usecase now require it by type:

- `authorize` runs first on every call, before the cache (or its absence) is
  looked at. It makes the same assertion the usecases behind `compute` make.
- The row scope is part of the key. `taskRowScopeKey(ctx)` already named the
  one difference two people of a workspace can see in the legacy product's
  data, which rows of `Task` they may read: the modules the person may read
  and, once there is one, the person. It was applied to task lists and the
  task metrics; it now covers every cached payload carrying task rows or
  counts.

```
key = <prefix>:<what>:<tenant or org>:m<row scope>:<version(s)>[:<params>]
```

The version counters stay the tenant's. A person's own entry is therefore
dropped by the same write that drops everybody else's.

## Files

| File | Role |
|---|---|
| `src/lib/cache/ssr-cache.ts` | requires `authorize` and `scope`; key version 2 |
| `src/lib/cache/aggregation-cache.ts` | requires `rowScope`, apart from `scopeKey`; key version 2 |
| `src/lib/cache/list-cache.ts` | control and risk lists use the task row scope; `SHARED_ROW_SCOPE` |
| `src/lib/cache/aggregation-registry.ts` | the readiness overview depends on `task` |
| six `page.tsx`, eight aggregation routes | state their check and their scope |
| `tests/guards/cached-reads-ask-for-every-reader.test.ts` | derives the assertions from the usecases and compares |

## Decisions

- **`rowScope` is separate from `scopeKey`.** The task metrics had joined the
  two, which also named the version counters after the person. No write bumps
  such a counter, so those figures moved only when the entry expired.
- **One scope for every page, also where no task is read.** The policies page
  could share its entry in a workspace that holds a module. A uniform rule is
  easier to hold than a per-page judgement, and the cost is a 30-second entry
  per person instead of per workspace.
- **Control and risk lists are per person where a module is readable**,
  because they carry counts of linked tasks. No module links a task to a
  control or a risk today, so this is ahead of need; the alternative is a rule
  that silently stops being true the day one does.
- **A workspace with no module is unchanged.** The scope is `-` and everybody
  shares one entry, so the hit ratio there does not move.
- **The key version was raised** rather than left to expire: an entry written
  by the previous build has another meaning, and both builds run side by side
  during a deploy. The version COUNTERS keep their names, so a write on either
  build invalidates the entries of both.
- **A role is not in the key.** No cached payload varies with a role beyond
  passing the read check. One that did would add it to its scope.
