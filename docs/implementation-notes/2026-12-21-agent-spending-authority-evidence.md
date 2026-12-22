# 2026-12-21 — Monthly evidence of agents' spending authority, and a report of it (Agent Pay Phase 3)

**Commit:** `feat(agentic): file each agent's spending authority as monthly evidence and report it in the governance pack (Agent Pay 3.1, 3.2)`

Phase 3 steps 3.1 and 3.2 of `docs/ai-architecture/mastercard-agent-pay.md`. No
Mastercard call, no payment credential and no new permission key. Step 2.4 is
not part of it.

## Design

```
AgentSpendingAuthority (row changed in place) ─┐
AuditLog (declared, narrowed, reviewed, …) ────┤ loadSpendingAuthorityMonth ──► one artefact per agent
Finding (undeclared, widened while active) ────┤ (one read, cut in memory)      per month, per control
AgentKillSwitch + PlatformAgentKillSwitch ─────┤        ▲
AgentHarnessScan (contract, sources) ──────────┴► paymentDiscoveryBasis ──► report 7 of the pack
```

- **The kind** `AGENT_SPENDING_AUTHORITY_PER_AGENT` goes through the shared
  emitter: the five-column identity, the share lock on the agent row first, the
  refusal of a retired agent, the retirement withdrawal, the digest that binds
  the agent and the one-way status correction are the existing code, unchanged.
  Its targets are the eight requirements step 0.4 recorded.
- **Who gets one.** An agent that held an envelope at some moment of the month
  and is not retired, whether or not anything was recorded against it.
- **`APPROVED` or `NEEDS_REVIEW`.** `APPROVED` needs an envelope, a second
  person's review of every envelope in force, reads that did not hit a bound,
  and no search for undeclared payment that fell short.
- **The basis of a zero.** Inflect learns that an agent can pay only when a scan
  reads its code and finds a payment client. `paymentDiscoveryBasis` answers
  NOT_RUN (nothing that reads code is set up), INCOMPLETE (something was meant
  to look and fell short) or COMPLETE, and the evidence and the report print the
  same sentences.
- **The report** lists the envelopes by rail, each with its last review and its
  open findings, then the findings.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261221200000_agentic_evidence_spending_authority_kind/` | Widens the kind CHECK and the per-agent scope CHECK |
| `prisma/migrations/20261221200100_agent_harness_scan_contract/` | `AgentHarnessScan.contract`, nullable |
| `src/lib/agentic/spending-authority-evidence.ts` | The facts a body may render, its completeness and its text |
| `src/lib/agentic/payment-discovery-basis.ts` | Whether a count of no undeclared payment rests on a scan that looked |
| `src/lib/agentic/evidence-artefact.ts` | The kind, its eight targets, the withdrawal notice |
| `src/app-layer/services/spending-authority-facts.ts` | The reads, shared by the emitter and the report; read-only |
| `src/app-layer/usecases/agentic-evidence-emission.ts` | Plans the kind and re-emits its closed months |
| `src/app-layer/usecases/agent-harness-scans.ts` | Stores the contract a report named |
| `src/app-layer/usecases/agent-governance-reports.ts`, `src/lib/agentic/{report-definitions,report-measures,pack-document}.ts` | Report 7, its metric definitions, its two reasons for no figure, and its section of the filed document |
| `src/app/t/[tenantSlug]/(app)/agents/reports/{ReportsClient,SpendingAuthorityRows}.tsx`, `messages/{en,bg}.json` | Report 7 on the page |

## Decisions

- **One deploy, not two.** `kind` is text under a CHECK, not an enum. A
  container built before this change never writes the new value, skips a kind it
  does not know when it sweeps, and withdraws a retired agent's artefacts by
  agent whatever their kind.
- **A closed month is not rebuilt from an envelope that changed after it.** An
  envelope is one row changed in place, unlike a receipt or a scan. Rebuilding
  October in December would print December's limits as October's. So a closed
  month is written again only for agents none of whose envelopes changed since,
  and the others keep what the month's last daily pass wrote. The cost: a change
  in the last hours of a month, or an envelope declared and changed again across
  the month's end, can be missing from that month's artefact. It is on the audit
  log.
- **A scan now stores the contract it was sent under.** Payment clients are
  reported from `/4` on, so a complete `/2` or `/3` scan shows none because it
  did not look, and nothing stored said so. NULL, on a scan stored before, reads
  as "not known to have looked". The next scan clears it.
- **A search nobody set up does not hold the month back.** NOT_RUN is said in
  the body as NOT ASSESSED and leaves the status alone, because the workspace
  never claimed to have looked. INCOMPLETE does hold it back.
- **Findings, kills and the size of a limit never decide the status.** The
  status says whether the record is complete, as it does for harness scans and
  probe runs. A month in which an agent was stopped, read in full, is complete
  evidence of exactly that.
- **What the body leaves out.** Evidence is the widest read surface the product
  has and travels in an audit pack's share link. The token requestor and its
  reference, merchant names and category codes (counts only), every person, the
  agent's name, a kill's reason and a finding's text are not fields of the fact
  types, so they cannot be printed. The limits and the currency are there,
  because the envelope as declared is what the artefact is evidence of. The
  report shows no amount.
- **The report's zeros differ.** "No agent has declared spending authority" is a
  measured count of the register and stands beside the basis. "No agent can pay
  without a reviewed limit" is a claim about agents' code, so it is
  `NOT_ASSESSED` until a scan has looked. An open finding is counted whatever
  the scan's state: a scan that fell short still found what it found.
- **Closed months are read one row per month.** The re-emission read one row per
  artefact, up to 500. A kind with a row per agent and control would have
  crowded older months out of that read, so it is now grouped by month, for the
  harness and probe kinds too, with the same rule: the earliest stamp of a month
  decides.
