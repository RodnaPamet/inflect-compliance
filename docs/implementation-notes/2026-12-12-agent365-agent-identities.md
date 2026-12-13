# 2026-12-12 — Agent 365 step 2: Entra agent identities and the run gate

## Design

`AgentEntraIdentity` holds, per registered agent, the Entra agent identity a
person created for it in the customer's tenant through the workspace's
`microsoft-agent-365` blueprint connection. `usecases/agent-entra-identity.ts`
is its only writer.

```
POST /admin/agents/:id/agent-365  (admin.agent_registry, a person)
  └─ connection: exactly one enabled microsoft-agent-365, decrypted
  └─ sponsor: owner email ─emailKey─▶ ConnectedIdentityAccount (entra-id,
     same Entra tenant, ACTIVE) ─▶ exactly one object id, else refuse
  └─ claim: PENDING row (unique per agent; stale after 15 min)
  └─ blueprint token ─▶ POST /beta/servicePrincipals/microsoft.graph.agentIdentity
  └─ row ACTIVE + AGENT_ENTRA_IDENTITY_CREATED audit   (failure: claim released)

startWorkflowRun / executeQueuedWorkflowRun
  └─ agentEntraIdentityRunRefusal(tenant, agent)
       no ACTIVE row ─▶ not gated
       else token ─▶ GET /v1.0/servicePrincipals/{id} ─▶ enabled? run : refuse
```

## Files

| File | Role |
| --- | --- |
| `prisma/schema/agentic.prisma`, migration `20261212160000_agent_entra_identity` | Table, CHECKs (state shape, GUIDs), RLS |
| `src/app-layer/integrations/providers/microsoft-agent-365/agent-identity.ts` | Graph create / read / delete |
| `src/app-layer/integrations/providers/microsoft-agent-365/graph-http.ts` | Fixed hosts, capped body reader |
| `src/app-layer/integrations/providers/microsoft-agent-365/index.ts` | `requestBlueprintToken`, shared by the Test and Step 2 |
| `src/app-layer/usecases/agent-entra-identity.ts` | Register, remove, view, the run gate |
| `src/app/api/t/[tenantSlug]/admin/agents/[agentId]/agent-365/route.ts` | GET / POST / DELETE |
| `src/app-layer/usecases/workflow-runs.ts` | The gate at admission and at each queued segment |
| `docs/data-retention.md`, `messages/*.json` | Retention row, audit labels |

## Decisions

- **Owner decisions of 2026-12-12**: explicit per agent; the owner as sponsor
  or nothing; disabled in Entra refuses runs and changes nothing in Inflect;
  no write ladder for identity writes.
- **The sponsor must come from the same Entra tenant.** A directory sync of
  another tenant holds object ids that name nobody in the blueprint's tenant,
  so only `entra-id` connections whose configured tenant equals the
  blueprint's count.
- **A claim row before the Graph call.** The create is outside any
  transaction; the unique key on the agent makes a concurrent register lose
  at the database. A process that dies mid-create leaves a PENDING row that a
  later register may take over after 15 minutes; its identity, if Graph made
  one, carries the agent's id in its display name so an administrator can find
  it.
- **The gate reads Graph on every run start of a registered agent**, with a
  fresh token. No cache: a disable in Entra takes effect at the next run, and
  the cost lands only on agents somebody registered. An unreadable identity
  refuses: unknown is not enabled.
- **Removing keeps the row** (DELETED) so the register can show what was
  there; registering again overwrites the Entra ids, and the audit rows keep
  every earlier one.
- **No UI and no retirement hook yet.** Both are the second part of Step 2.
