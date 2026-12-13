# 2026-12-13 — `get_harness_register` carries the operation facts (scanent #86)

## Design

The harness ladder's H4 ("observed and stoppable") and H5 ("evidenced") ask
about records of things that happened. Only the register holds them, so the
read the scanner already calls, `get_harness_register`, now returns per agent
an `operation` block beside `enforcement`. The block is built by
`readHarnessRegisterOperation` in its own module and joined by agent id.

Each of nine facts carries `met`, decided here with the owner's windows, so the
scanner maps it to a verdict and never computes a window or a threshold. `met`
is `null` when a read went past its cap (5000 rows): unread, never a guess.

| Fact | Criterion | Met when |
|---|---|---|
| `decisionLog` | `H4.ledger_baseline` | first decision ≥ 30 days old and one in the last 30 days |
| `receipts` | `H4.receipts` | ≥ 1 receipt in 30 days through the agent's keys, all verified |
| `killDrill` | `H4.kill_switch_drilled` | the last completed drill PASSED within 30 days, AGENT scope honoured, no call after the kill (tenant fact) |
| `tokenBudget` | `H4.token_budget` | the tenant has a monthly agent token budget |
| `asiCoverage` | `H5.asi_coverage` | every installed ASI control has a CURRENT artefact for the tenant or this agent, period ended within 30 days |
| `evidence` | `H5.evidence_emitted` | both per-agent kinds exist for the last closed month, all APPROVED |
| `skills` | `H5.skills_evaluated` | skills mounted in 30 days, or the profile in force names none |
| `sampleAudit` | `H5.sample_audit` | ≥ 1 sampled proposal answered in 90 days |
| `independentAudit` | `H5.independent_audit` | an ACTIVE, independent auditor's workpaper in 90 days, with a sample internal audit answered (tenant fact) |

## Files

| File | Role |
|---|---|
| `src/app-layer/usecases/agent-harness-register-operation.ts` | The nine reads and rules |
| `src/app-layer/usecases/agent-harness-register-read.ts` | Calls it and adds `operation` to each agent |
| `tests/unit/agent-harness-register-operation.test.ts` | Each fact, both sides, over a fake transaction applying the reads' filters |
| `tests/unit/agent-harness-register-enforcement.test.ts` | Its fake gains the new delegates, empty |
| `tests/integration/agent-harness-register-read.test.ts` | Two tenants: one tenant's log and drill meet none of the other's facts |
| `docs/agentic-harness-scanner-dpia.md` | What the block carries, and that it adds no destination or category |

## Decisions

- **The owner's six decisions (scanent #86, 2026-12-13)** are the rules:
  register only; windows 30/30/30/90/90; every receipt verified; monthly
  budget or a per-run cap in the profile; the installed ASI controls; "names no
  skill and mounted none" meets skills.
- **Decision 4's second arm reads nothing today.** A profile version has no
  token setting, and the engine's run ceiling binds every run alike, so it
  tells no agent apart. Only the monthly budget meets `tokenBudget` until a
  profile setting exists.
- **Two windows are this module's**, not the owner's: skills (30 days, the
  ledger's) and an ASI artefact's currency (period ended within 30 days).
- **Two facts are the tenant's.** The drill stops a drill agent, not every
  agent; the audit procedures sample IAM populations, not an agent. Each block
  says `tenantFact: true`, so the scanner's pointer can say what was shown.
- **Attribution is Inflect's binding.** Receipts through `mcpKeyId` and every
  key ever bound to the agent (a revoked key's receipts stay its), never
  pipelock's `agentId`. Independence is `evaluateAuditorIndependence` over the
  auditor owner's membership and the audited agents they own, the same rule
  the workpaper seam applies.
- **ASI controls come from `resolveTargetControls`**, the emitter's own
  resolution, filtered to `ASI\d{2}` codes, so the read and the emitter cannot
  disagree about what is installed.
- **`groupBy` for the two counts.** The decision log and receipts are counted
  by agent and by key; `findMany` with `distinct` would fetch every row.
