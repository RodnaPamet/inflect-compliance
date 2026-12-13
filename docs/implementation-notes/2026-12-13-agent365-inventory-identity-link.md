# 2026-12-13 — Agent 365 Step 4a: the harness ingest links Inflect's own Entra identities

## Design

Step 2 gave a registered agent an Entra agent identity, a service principal in
the customer's tenant, recorded as `AgentEntraIdentity`. A harness scan of that
tenant (the existing `entra-sp` source today, the Agent 365 inventory source
once scanent releases it) reports the same principal as `entra:sp:<objectId>`.
Before this change it arrived as a shadow agent, although Inflect made it.

The owner decided (2026-12-13) that the ingest links it automatically, under
the rule the registration intake's link already follows (#3712). That rule
lives in the scanner package's planner (`planHarnessScan`), fed by
`intakeClaims`. So the ingest does not add a second link path: it joins the
identity rows into the same claims map before the planner runs.

```
report ids ──► reportedObjectIds ─┐
intake rows ─► intakeClaimsByDiscoveredId ─┼─► registerClaimsFor ─► planHarnessScan(intakeClaims)
AgentEntraIdentity (ACTIVE, by object id) ─┘            │
                                                         └─► conflicts → AGENT_ENTRA_IDENTITY_LINK_CONFLICT
```

## Files

| File | Role |
| --- | --- |
| `src/lib/agentic/entra-identity-harness-link.ts` | Pure: object ids a report names; the joined claims; the disagreements |
| `src/app-layer/usecases/agent-harness-scans.ts` | Reads ACTIVE identities for the reported object ids; passes the joined claims; audits both kinds of disagreement |
| `messages/{en,bg}.json` | Audit action label |

## Decisions

- **Keyed on the object id, case-insensitively.** The harness speaks
  `entra:sp:<objectId>`; `servicePrincipalObjectIdOf` already parses it for the
  service-principal disable, so the same parse is used. A GUID that two of a
  report's ids spell differently maps to nothing.
- **ACTIVE identities only.** A DISABLED identity belongs to a retired agent;
  a DELETED one no longer exists in Entra. The register row's own standing is
  still asked through `isIntakeClaimLinkable`, so a RETIRED agent whose disable
  Graph did not confirm (row still ACTIVE) links nothing either.
- **When the intake and the identity disagree, neither links.** Both are the
  register's own records. Choosing one would be a rule nobody decided; the
  finding stays open and the disagreement is audited for a person.
- **A report naming another live row still wins**, as it does over the
  intake. The planner reports that case as an intake conflict; the ingest
  writes it as an identity conflict when the claim was the identity's, so the
  intake's audit action is never written about a row the intake never made.
- **No contract change.** This works with the `entra-sp` source already
  shipped. The new scanent source and the contract bump are Step 4b, which
  waits for the scanent release; the scanent session was told the id form
  Inflect keys on.
- **Interaction with the service-principal disable.** A linked `entra:sp:`
  principal is what the orphan pass's service-principal disable reads. An
  agent whose owner departs can therefore have its Agent 365 identity disabled
  through that path, at the rung its connection is on, and at AUTOMATIC only
  after a person confirms the link — the same as any other linked principal.
