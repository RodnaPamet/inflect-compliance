# 2026-12-13 — Agent 365 Step 5b4a: Work IQ writes in a run

## Design

5b3 offered a run Work IQ's eight reads and withheld everything else. 5b4a
offers the four writes of Microsoft's tool reference (`create_entity`,
`update_entity`, `delete_entity`, `do_action`) on the external write ladder,
with three owner decisions of 2026-12-13 (#6340):

1. AUTOMATIC needs an approved parameter set, as every unattended write does.
2. Prior state is read for updates and deletes only. A create makes a record
   that does not exist yet, and an action (send mail, copy, move) changes no
   record in place, so reading first would fail or put a whole collection
   into the journal. The journal records "nothing to read" instead.
3. At PROPOSE_ONLY the approver's own token sends the write (5b4b).

Plus the standing decision of 5b: the background dispatch never sends a Work
IQ write. It holds no delegated token, and the run's token is gone by the time
it runs.

```
run (member's OBO token, one segment)
  └─ dispatchWrite
       ├─ prior state: fetch (update/delete) | NOTHING_TO_READ (create/action)
       ├─ DRY_RUN       → recordIntent
       ├─ PROPOSE_ONLY  → createAgentProposal  (approval refused until 5b4b)
       └─ AUTOMATIC     → openAutomaticExternalWrite (set, cap, row, Art 12)
                          → sendWorkIqWriteInRun: claim → callTool → settle
external-write-dispatch pass
  └─ Work IQ row: fresh → left to its run; unclaimed > 1 h → FAILED; claimed → stale-claim rule
```

## Files

| File | Role |
|---|---|
| `providers/microsoft-agent-365/work-iq-server.ts` | `WORK_IQ_WRITE_TOOLS`, `WORK_IQ_NOTHING_TO_READ_TOOLS`, `workIqToolIsOffered`, `workIqNothingToReadPriorState` |
| `usecases/external-mcp-tools.ts` | offers listed reads and listed writes, withholds the rest; marks a Work IQ tool `workIq` |
| `lib/mcp/tools/external-tools.ts` | the nothing-to-read prior state; the in-run send after the AUTOMATIC row opens |
| `usecases/external-write-work-iq.ts` | `sendWorkIqWriteInRun`: the pass's claim, send and settle, on the run's transport |
| `usecases/external-write-dispatch.ts` | never sends a Work IQ row; the two result helpers moved to the new module |
| `usecases/external-write-approval.ts` | refuses approving a Work IQ write before anything is written |
| `src/data/error-i18n/bg.json` | the refusal's Bulgarian |

## Decisions

- **The row is opened before the send, exactly as for any AUTOMATIC write.**
  The set, the rolling-window cap and the Art 12 decision stay in one usecase;
  only the sender differs. The claim is the pass's conditional `updateMany`, so
  the pass and the run can never both send one row.
- **The pass asks "is this Work IQ" first.** Any later refusal (the credential
  resolver refuses a Work IQ connection) would otherwise settle a fresh row
  FAILED in the moment between its open and its run's claim. A row still
  unclaimed after an hour was never sent, because the claim precedes the call,
  so FAILED is the honest outcome.
- **Unknown Work IQ tools stay withheld.** A tool on neither list is not
  treated as a write to be governed by the ladder: nobody has classified it.
- **Approval is refused rather than left to the pass.** A PENDING row the pass
  will never send would fail an hour later, out of the approver's sight. The
  refusal throws inside the approval claim, which hands the proposal back to
  PENDING, so 5b4b can approve it.
- **A result counts as APPLIED on Work IQ's 2xx.** No Work IQ tool is in
  `ASYNC_DELIVERY_TOOLS`; nothing measured says Work IQ accepts and delivers
  later. An MCP error result, Microsoft's own policy refusal included, is
  INDETERMINATE.
