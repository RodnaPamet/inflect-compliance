# 2026-12-21 — Agent memory, Step 8: retention and the DSAR erasure

**Commit:** see the pull request for agent memory Step 8.

## Design

Nothing deleted an agent's memory unless a person did. A row past `expiresAt`
and a row a newer one replaced were hidden from recall but stayed in the table,
and a memory naming a person survived that person's erasure. Owner decision
D-MEM-10 closes both:

```
data-lifecycle (daily)
  └─ purgeRetiredAgentMemories
       ├─ groupBy tenant: expiresAt < now                → purgeExpired per tenant   → DATA_PURGED {basis: EXPIRED}
       ├─ groupBy tenant: supersededAt set, not expired
       │    └─ TenantSecuritySettings.agentMemoryReplacedKeepDays (0 | 7 | 30 | 90, default 0)
       │    └─ groupBy with one OR arm per tenant cutoff → purgeReplaced per tenant  → DATA_PURGED {basis: REPLACED}
       └─ agent_memory.purge {basis}

eraseUser (operator command) — one transaction
  plan → workspaces → request re-read → register cleared
  → AgentMemoryRepository.deleteNamingPerson(subjectUserId)   ← new
  → audit trail pseudonymized → erasure record → User deleted
```

The keep period is the one agent oversight setting that is not a switch. It is
written by the same owner-only usecase as the six switches, audited in the same
row, and chosen in the Memory group on Admin → AI features.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261221130000_agent_memory_replaced_keep_days/` | The column and its CHECK |
| `prisma/schema/auth.prisma` | `agentMemoryReplacedKeepDays` |
| `src/lib/agentic/memory/replaced-keep-days.ts` | The vocabulary and its strict read (off the list reads 0) |
| `src/app-layer/usecases/agent-oversight-settings.ts` | The one writer, extended with the keep period |
| `src/app/api/t/[tenantSlug]/admin/agent-oversight/route.ts` | The body accepts it, from the closed list |
| `src/app/t/[tenantSlug]/(app)/admin/ai-features/AgentOversightSection.tsx` | The choice in the Memory group |
| `src/app-layer/repositories/AgentMemoryRepository.ts` | `purgeExpired`, `purgeReplaced`, `deleteNamingPerson` |
| `src/app-layer/jobs/data-lifecycle.ts` | `purgeRetiredAgentMemories` |
| `src/app-layer/jobs/executor-registry.ts` | Runs it in `data-lifecycle`, before the tenant purge |
| `src/app-layer/jobs/dsar-erasure.ts` | The erasure deletes memories naming the subject; the receipt counts them |
| `scripts/dsar-erase.ts` | Prints the count |
| `src/lib/observability/integration-metrics.ts` | `agent_memory.purge` |

## Decisions

- **Expired rows go on the next sweep, whatever the setting.** The keep period
  is only for replaced rows: the owner was asked about those. An expired row's
  retention was already chosen by the approved version that wrote it.
- **The two bases are disjoint** (a REPLACED row is not expired), so the dry
  run's counts add and each attestation names its own basis.
- **An unknown or missing keep period reads as 0.** The side that keeps nothing:
  a value nobody could have set must not keep data longer, and a tenant that
  never opened the page is swept, not exempted.
- **Counts, never ids, in the attestation.** A memory can name a person, and an
  audit row naming the memory would outlive it, so the `DATA_PURGED` row follows
  the identity artefact purge's shape.
- **The erasure deletes, it does not pseudonymize.** A memory is an agent's
  working state, not the person's authored content and not a record of what
  happened. It goes before the audit trail is pseudonymized, inside the same
  transaction, so a refused erasure leaves every memory in place.
- **Removing a member deletes nothing** (the owner's answer). Until an erasure,
  a memory naming a departed person stays recallable.
- **No new index.** The sweep's reads are tenant-wide by date and the erasure's
  by subject across tenants. The table is bounded (500 live rows per agent),
  the sweep runs once a day and the erasure is rare, so the existing
  tenant-leading indexes are left as they are.
