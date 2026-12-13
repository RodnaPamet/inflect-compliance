# 2026-12-13 — Agent 365 Step 5b3: Work IQ reads in a run, as the member

**Commit:** see the pull request for #6340 (5b3).

## Design

```
startWorkflowRun ── runMayClaimWorkIq? ──► createSealedRun (one transaction)
                                              ├─ WorkflowRun row
                                              └─ claimWorkIqAtAdmission: agent holds a Work IQ grant?
                                                   → claim the member's staged sign-in (5a)
engine segment ── resolveMcpInvocation(ctx, { runId }) ──► resolveGrantedExternalTools
   Work IQ connection: workIqTokenForRun (5b1) → tools/list with Bearer <exchanged>
                       → reads on Inflect's list, pinned → offered (classifiedRead)
                       → everything else withheld (5b4)
   any other connection: unchanged (stored credential, readOnlyHint)
```

## Files

| File | Role |
| --- | --- |
| `providers/microsoft-agent-365/work-iq-server.ts` | `WORK_IQ_READ_TOOLS`, `workIqToolIsRead` |
| `usecases/agent-365-work-iq.ts` | `runMayClaimWorkIq`, `claimWorkIqAtAdmission` |
| `usecases/workflow-runs.ts` | The claim inside the run-creation transaction |
| `usecases/external-mcp-tools.ts` | Run-token exchange for Work IQ; writes withheld; catalogue classification |
| `lib/mcp/tools/external-tools.ts` | `classifiedRead` on the send route; `sendWrites` for offer and dispatch |
| `lib/mcp/auth.ts` and the four engines | The run id reaches the resolver |

## Decisions

- **Person-started runs only** (owner decision). An automation rule's run is
  attributed to its owner but fires while they are away, so it never spends
  their sign-in. API keys, A2A deliveries and jobs are refused likewise.
- **Inflect's read list, server can narrow** (owner decision). Work IQ's
  annotations are unobserved; under the general rule an unannotated tool is a
  write, which would have offered nothing. Only names on Microsoft's read list
  count, and `readOnlyHint: false` withdraws one; nothing widens the list.
- **Claim only when the agent holds a Work IQ grant.** A run that cannot use
  Work IQ never spends the member's one-run sign-in.
- **One exchange per segment.** The transport's authorization is set at
  invocation build, which every segment repeats. The token lives in memory
  for that segment and is never stored or logged.
- **Omissions are logged by name**, as an unreachable server is, rather than
  added to the offer's omission list, which covers only tools that reached
  the invocation.
