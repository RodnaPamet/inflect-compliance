# 2026-12-18 — Comments, watchers, links and the Activity of PM work items (A2c)

**Commit:** `feat(modules): comments, watchers, links and the Activity of PM work items (A2c)`

## Design

The third of A2's four parts: Islestone's 2.2 collaboration usecases on a work
item, trimmed of every later area's branch (mentions, attachments, search
vectors, the marked answer, bells and the watcher fan-out). Comments are item
text, stored encrypted beside their projection; the author edits, the author
or one who administers the module deletes, and an administrator's delete of
another person's comment is moderation. The Activity merges the item's audit
entries with its live comments, one keyset page.

The Activity reads Platform's `AuditLog` by entity id, which needed an index
Platform's table lacked. A plain migration would block every audited write
while it builds, so (decision 846) production builds it CONCURRENTLY through a
`VM apply` action shipped first, and the migration says `IF NOT EXISTS`.

## Files

| File | Role |
|---|---|
| `src/app-layer/usecases/pm/work-item-collab.ts` | Comments, watchers, links and the Activity |
| `src/app-layer/repositories/pm/WorkItemCollabRepository.ts`, `WorkItemActivityRepository.ts` | Their queries |
| `src/app-layer/policies/pm/comment.ts` | Who edits and deletes a comment |
| `src/app-layer/usecases/pm/policy.ts` | `refusePm`: a refusal decided past the key, audited |
| `prisma/migrations/20261218230000_audit_log_entity_index/` | The trail's entity index, IF NOT EXISTS |
| `src/app/api/t/[tenantSlug]/pm/work-items/[workItemId]/{comments,watchers,links,activity}/**` | Seven routes |
| `scripts/pm-seed-scale/work.ts` | The seed's comments, under the workspace's own key |
| `tests/guards/pm-change-notice-seams.test.ts` | Rule 3: every module writer of a noticed table records a notice |
| `tests/integration/pm-work-items.test.ts` | The rules against a real database |

## Decisions

- A comment's refusals past the key write `AUTHZ_DENIED` as the key's do, through
  one helper (`refusePm`), rather than Islestone's direct audit append.
- The seed writes comments through the encrypting client under a source that
  is not `seed`: the `seed` source writes under the global key, which no
  production row carries.
- The change-notice rule exempts two writers with reasons rather than adding
  notices: a restore's re-placed row (its group's upsert notices cover it) and
  a member removal's unassignment, which runs in Platform's transaction with no
  PM collector.
