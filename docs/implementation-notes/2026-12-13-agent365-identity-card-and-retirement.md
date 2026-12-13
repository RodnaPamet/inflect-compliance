# 2026-12-13 — Agent 365 step 2b: the agent page card and the retirement disable

## Design

Step 2a (#6348) gave a registered agent an Entra agent identity and made run
admission read it. This step adds the two parts that remained of #6337: the
agent page shows the identity, and retiring the agent disables it (owner
decision 9, 2026-12-12: "Disable it").

```
retireRegisteredAgent  ── transaction commits (status, cascade, audit) ──▶
  disableEntraIdentityAfterRetirement(ctx, agentId)      never throws
    no ACTIVE row               ─▶ NO_IDENTITY
    token ─▶ PATCH /beta/servicePrincipals/{id} { accountEnabled: false }
      204                       ─▶ row DISABLED (disabledAt) + AGENT_ENTRA_IDENTITY_DISABLED
      404                       ─▶ row DELETED + AGENT_ENTRA_IDENTITY_DELETED (alreadyGone)
      anything else             ─▶ FAILED, row stays ACTIVE
  returned to the caller as `entraIdentity`

PATCH /admin/agents/:id/agent-365   retryRetirementDisable   (register key, a person,
                                    RETIRED agent, ACTIVE identity)
```

The card (`tabs/Agent365IdentityCard.tsx`) reads `GET …/agent-365`, which now
returns the page view: the identity, the connection's state (`CONNECTED`,
`NONE`, `AMBIGUOUS`), whether the agent is retired, and `offers` computed on
the server for this viewer. The card offers Register, Remove and "Disable in
Entra" only where `offers` says so, ANDed with the page's edge-aware register
gate.

## Files

| File | Role |
| --- | --- |
| migration `20261213090000_agent_entra_identity_disabled` | `disabledAt`; state `DISABLED`; CHECK pairing them |
| `providers/microsoft-agent-365/agent-identity.ts` | `disableAgentIdentity`: the one PATCH, body fixed |
| `usecases/agent-entra-identity.ts` | page view with offers; retirement disable; retry |
| `usecases/agent-registry.ts` | `retireRegisteredAgent` calls the disable after its transaction |
| `api/t/[tenantSlug]/admin/agents/[agentId]/agent-365/route.ts` | `PATCH` for the retry |
| `agents/[agentId]/tabs/Agent365IdentityCard.tsx` | the card, on the overview beside the service-principal link |

## Decisions

- **After the commit, never inside it.** A Graph call inside the retirement
  transaction would hold the agent row lock across a network round trip, and a
  rollback could not take back a disable Entra had already applied. Retirement
  is the act that must happen; the disable follows it and reports.
- **An unconfirmed disable leaves the row ACTIVE.** Recording DISABLED on a
  failure would hide an identity still enabled in the customer's tenant. The
  card says so for a retired agent and offers the retry; Remove stays offered
  too.
- **Disable, not delete.** Decision 9: the identity stays in the customer's
  directory as a record, disabled. A person can still remove it.
- **The PATCH body is a literal.** The graph-seam guard asserts the file sends
  exactly one PATCH, with `JSON.stringify({ accountEnabled: false })`, and never
  `accountEnabled: true`: nothing in Inflect re-enables an identity. Re-enabling
  is the customer's act in Entra.
- **A DISABLED row is not read by the run gate.** Only ACTIVE rows are; the
  agent is RETIRED, which refuses every run already.
