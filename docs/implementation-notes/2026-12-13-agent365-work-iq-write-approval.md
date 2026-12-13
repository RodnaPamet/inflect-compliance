# 2026-12-13 — Agent 365 Step 5b4b: approving a Work IQ write on the approver's sign-in

## Design

5b4a put Work IQ writes on the external write ladder and refused approving a
PROPOSE_ONLY one. 5b4b sends it when a person approves it, under that person's
own fresh Microsoft sign-in and in their name (owner decisions of 2026-12-13 on
#6340: the approver sends it; the approver's own token, Work IQ's scope asked
directly).

```
proposals page: Approve (Work IQ write)
  → POST /agent-proposals/:id/work-iq-approve      (approve route's gate, a person)
      startWorkIqWriteApproval: pending Work IQ write? may approve? → authorize URL
      flow cookie: purpose APPROVE_WRITE, proposalId, PKCE verifier
  → Microsoft sign-in (customer's sign-in app, Work IQ scope)
  → /api/integrations/agent-365/work-iq/callback
      completeWorkIqWriteApproval:
        exchange code → token; oid must be the approver's own account
        approveAgentProposal(ctx, id, { workIqAuthorization })
          openApprovedExternalWrite:
            rung check; connection still Work IQ
            update/delete: paired read with the token, canonical compare
            beginWrite (PROPOSE_ONLY) → sendWorkIqWrite (claim, send, settle)
        read the journal row → outcome
  → back to /agents/proposals?proposal=<id>&workiqwrite=<outcome>
```

## Files

| File | Role |
|---|---|
| `usecases/agent-365-work-iq-write-approval.ts` | start and complete the approval sign-in; the outcome list; `isWorkIqWriteProposal` |
| `api/t/[tenantSlug]/agent-proposals/[id]/work-iq-approve/route.ts` | returns the sign-in address and binds the flow |
| `api/integrations/agent-365/work-iq/callback/route.ts` | the `APPROVE_WRITE` branch |
| `providers/microsoft-agent-365/work-iq-flow.ts` | the third purpose, with the proposal sealed in |
| `usecases/agent-proposals.ts` | `ApproveOptions.workIqAuthorization`, passed to the external-write approval |
| `usecases/external-write-approval.ts` | the drift check, the row and the send for a Work IQ write |
| `usecases/external-write-work-iq.ts` | `sendWorkIqWrite` (renamed from the in-run name; it now serves both senders) |
| `agents/proposals/page.tsx`, `AgentProposalsClient.tsx` | the Work IQ Approve, and the outcome notice |

## Decisions

- **The ordinary approval, not a second one.** The callback calls
  `approveAgentProposal`, so four-eyes, the window, the tiering, the rung and
  the audit are the queue's own. A tiered proposal's first signature sends
  nothing; the approver who completes it signs in and sends it.
- **The drift check happens before the row.** A refusal throws inside the
  approval's claim, which hands the proposal back to pending; an approval
  never stands over a write that was not attempted.
- **The approval stands once the write was attempted.** Whatever Work IQ
  answers is settled on the journal row; the page reports it from the row.
- **The token is never a request field.** Only the callback, after holding the
  token to the approver's account, passes it; the approve route forwards edits
  and the base digest alone.
- **One callback for three purposes.** The customer's sign-in app keeps one
  redirect URI; the sealed flow says what the sign-in was for.
