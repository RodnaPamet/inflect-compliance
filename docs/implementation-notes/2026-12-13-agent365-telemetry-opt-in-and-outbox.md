# 2026-12-13 — Agent 365 telemetry: the owner's opt-in and the run outbox (Step 3a)

**Commit:** see the pull request for #6338 (Step 3a).

## Design

Step 3 of `docs/microsoft-agent-365-integration-design.md` sends finished
agent runs to Microsoft Agent 365 observability. It is split in two:

- **3a (this change)** decides WHETHER and WHICH: the owner's opt-in, and an
  outbox row per finished run that should be sent.
- **3b** decides HOW: the two-hop agent identity token, the eligibility read,
  the OTLP spans built from stored rows, the POST, and reading Microsoft's
  per-sink answer.

```
WorkflowRun.status → terminal ──trigger──► Agent365TelemetryExport (PENDING)
        (only if opt-in on AND the agent's AgentEntraIdentity is ACTIVE)
owner PUT {enabled:false} ──usecase──► every PENDING row → CANCELLED
```

The trigger copies the shape of `a2a_push_enqueue`: SECURITY DEFINER, so it can
insert into a table `app_user` cannot insert into. It reads the opt-in and the
identity in the same statement, and `ON CONFLICT ("runId","tenantId") DO
NOTHING` holds one export per run whatever writes the status, including
repeated terminal writes and a run inserted already ended.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/auth.prisma` | Three opt-in columns on `TenantSecuritySettings` |
| `prisma/schema/agentic.prisma` | `Agent365TelemetryExport` |
| `prisma/migrations/20261213100000_agent365_telemetry_outbox/` | Columns, CHECKs, table, RLS, grants, the trigger |
| `src/app-layer/usecases/agent-365-telemetry-setting.ts` | The one writer of the opt-in; cancels pending exports on turn-off |
| `src/app/api/t/[tenantSlug]/admin/agent-365-telemetry/route.ts` | GET/PUT under `admin.tenant_lifecycle` |
| `src/app/t/[tenantSlug]/(app)/admin/ai-features/Agent365TelemetrySection.tsx` | The owner's section |
| `tests/guards/agent-365-telemetry-single-write-seam.test.ts` | One writer for the opt-in and for the outbox |

## Decisions

- **The acknowledgement is stored, not just checked.** Who acknowledged and
  when stay on the row after it is turned off, and a CHECK refuses
  `enabled = true` without both. A second writer could not flip the switch
  without naming somebody.
- **Owner-tier, and a person.** Same posture as the hosted Managed Agents
  opt-in: `admin.tenant_lifecycle`, refused for an API key, an agent and a job.
  The decision is what leaves for the customer's Microsoft tenant.
- **Turning on needs exactly one enabled connection; turning off needs
  nothing.** An owner must always be able to stop sending, even after the
  connection is gone.
- **Turn-off cancels, in the same transaction.** A run queued before the
  owner said stop is never sent after it. `CANCELLED` with
  `TELEMETRY_DISABLED`, settled, kept as the record.
- **Enqueue is gated on an ACTIVE identity, at the moment the run ends.** An
  agent registered later does not reach back for old runs; a disabled or
  deleted identity queues nothing. That is decision 5 (explicit per agent)
  applied to telemetry.
- **The row carries no content.** Spans are built from the run's stored rows at
  send time (decision of 2026-12-13, "send what's kept"), so the outbox holds a
  status and Microsoft's counts, nothing an erasure would need to reach.
- **Status is a CHECKed string, not an enum.** A new outcome in 3b is a CHECK
  change, not a two-deploy enum migration.
