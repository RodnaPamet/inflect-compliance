# 2026-12-22 — Where an agent publishes its signing keys (Agent Pay 2.4)

**Commit:** `feat(agentic): record and check each agent's signing key directory (Agent Pay 2.4)`

Step 2.4 of `docs/ai-architecture/mastercard-agent-pay.md`, "Know Your Agent
cross-check". It uses the directory reader of Web Bot Auth Phase 3
(`src/lib/web-bot-auth/directory-reader.ts`). No Mastercard call, no payment
credential and no new permission key.

## Design

```
a register manager ── PUT / POST / DELETE …/admin/agents/:agentId/signing-directory
                              │
job, daily at 06:19 UTC ──────┤
                              ▼
      1. read the recorded address           (short transaction)
      2. fetchKeyDirectory(address)          (nothing held; safeFetch, 5 s, 64,000 bytes, 100 keys)
      3. recordSigningDirectoryReading       (agent row FOR SHARE → advisory lock per agent
                              │               → conditional update → finding → audit)
                              ▼
   AgentSigningDirectory (one row per agent)      AGENT_SIGNING_DIRECTORY_INVALID
   address, who and when, last outcome,           one finding per agent, only while it
   last valid read, key ids, failed days          holds a live spending authority
```

- **What VALID records.** The site answered 200 at the standard path with the
  directory media type, inside the reader's limits, and the list held at least
  one usable Ed25519 key. The reader accepts an empty list as well formed; here
  it is `NO_USABLE_KEY`.
- **What VALID does not record.** The directory's own response signature is not
  checked (the reader does not check it), nor that the keys belong to this agent,
  nor that the agent signs with one of them. The card says the last part in
  words, because the badge is green.
- **The finding.** `planSigningDirectoryFinding` in
  `src/lib/agentic/signing-directory.ts` is the one rule:

  | A read finds | With a live envelope | Without one |
  | --- | --- | --- |
  | a definitive failure (refused, 4xx, wrong media type, too large, malformed, no usable key) | opens at once | nothing |
  | no answer in time, unreachable, 5xx, or "try again" (408, 425, 429) | opens on the second failed daily check in a row | nothing |
  | valid | closes | closes |

  A person withdrawing the agent's last live envelope also closes it, on the
  register or by accepting a recertification withdrawal. Clearing or changing the
  address, and an envelope that merely expires, hold it.
- **Nothing recorded** raises nothing. The card reads "Not recorded".

## Files

| File | Role |
| --- | --- |
| `prisma/schema/agentic.prisma`, `prisma/migrations/20261222180000_agent_signing_directory/` | The table, its CHECKs, RLS, and the shared retired-agent trigger |
| `src/lib/agentic/signing-directory.ts` | The pure half: outcomes, what each does to the finding, the finding's text |
| `src/lib/agentic/spending-authority.ts` | `liveSpendingAuthorityWhere`: neither withdrawn nor expired |
| `src/lib/web-bot-auth/directory-reader.ts` | An `http_error` now carries its status |
| `src/app-layer/usecases/agent-signing-directory.ts` | The only writer: set, check, clear, record a reading |
| `src/app-layer/usecases/agent-signing-directory-check.ts`, `src/app-layer/jobs/agent-signing-directory-check.ts` | The daily check of one workspace, and the sweep over live ones |
| `src/app-layer/usecases/agent-spending-authority.ts` | Both withdrawals end the finding |
| `src/app/api/t/[tenantSlug]/admin/agents/[agentId]/signing-directory/route.ts` | GET, PUT, POST (check now), DELETE |
| `src/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/SigningDirectorySection.tsx` | The section on the Spending authority card |
| `src/app/t/[tenantSlug]/(app)/risks/[riskId]/BowTiePanel.tsx` | Its view switch is the shared toggle group |

## Decisions

- **One table beside the agent, not columns on it.** The register row is locked
  and versioned by many paths. A read of another operator's server should not
  move it.
- **Clearing deletes the row.** "Not recorded" then has one representation, and
  the audit log keeps who recorded and cleared which site.
- **The address is stored only in the shape the reader reads.** The column holds
  an https host and the standard path and nothing else (a CHECK), so it can carry
  no query, sign-in or port, and the audit extension's copy of the row carries no
  secret.
- **A person's "Check now" is not a day.** It opens a finding on a definitive
  failure and closes one on a valid read, but it never counts towards the two
  failed daily checks, or two clicks a minute apart would make a finding out of
  one outage. A job delivered twice on one day also counts once.
- **The check reads the directory afresh, not through the reader's cache.** The
  cache serves the public door, where a stranger chooses the address and an
  hour-old answer is good enough. A check that reports a cached answer has not
  checked. Within one daily run an address is read once, however many agents and
  workspaces record it.
- **The result is written conditionally.** The row must still name the address
  that was read, and no later read may be recorded. A changed or cleared
  directory is left as it is.
- **HIGH and a nonconformity**, as the two sibling findings about agents that can
  spend are (`SPENDING_AUTHORITY_WIDENED`, `SPENDING_AGENT_UNDECLARED`): the
  subject can move money, and what the register says about it does not hold.
- **An agent that gains spending authority while its directory is already
  failing** gets its finding at the next check, daily or asked for. The
  declaration itself reads nothing.
- **No evidence shape changed.** The monthly spending evidence (3.1) and the
  governance pack's report 7 (3.2) do not carry the directory's state.
- **The product's primary-button ceiling goes down, not up.** The dialog's Save
  is one new primary. It is paid for by the bow-tie panel's Diagram / List
  switch, which painted a view choice as a primary button and is now the shared
  toggle group.
- **06:19 UTC**: a minute no other schedule uses, off the hour because the check
  reads other operators' servers, and after the orphan pass (05:15). It depends
  on no other pass.

## Operator notes

- Metrics: `agentic.signing_directory.pass{outcome}` and
  `agentic.signing_directory.read{outcome}`. Every read of one day failing as
  `unreachable` or `timeout` points at the deployment's own egress, and after a
  second such day every spending agent with a directory has a finding.
- Rollback: redeploy the previous image. The table is additive and nothing else
  reads it. Open findings stay for a person to close.
