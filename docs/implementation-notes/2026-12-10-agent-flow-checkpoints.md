# 2026-12-10 — A flow checkpoint parks the Tool Runner run (langflow 5.1, deploy 1 of 2)

**Commit:** `feat(agent-flow): a checkpoint holds the later steps back until a person resumes (5.1)`

## Design

A drawn flow may now carry a `checkpoint` step. D-L2-2 (2026-11-11) said the
kind arrives with its enforcement or not at all; the owner's four decisions of
2026-12-10 fixed what enforcement means:

1. **Hold the later tools back.** A node belongs to segment *n*, where *n* is
   the number of checkpoints it is reachable from. `flowSegments` returns the
   checkpoints in their one chain order and, per segment, the cumulative tools
   of every node in that segment or before. The Tool Runner passes the current
   segment's list to `offerToolSet` as `profileTools`, so a model cannot reach
   a later step's tool however it reads the operator's block. Two refusals keep
   the segments meaningful: checkpoints form one chain
   (`FLOW_CHECKPOINTS_UNORDERED`), and segment 0 uses a tool
   (`FLOW_CHECKPOINT_BEFORE_ANY_TOOL`).
2. **The run page is the approval.** The run stops by calling the
   engine-supplied `checkpoint` tool, which latches the existing DEFER stop.
   The park is the deferral's: `WorkflowRunDeferral` gained `kind`
   (PROPOSAL | CHECKPOINT) and `checkpointKey`, `proposalId` became nullable,
   and a CHECK pairs each kind with its field. Resume on the run page decides
   the checkpoint inside the resume's claim transaction
   (`decideCheckpointOnResumeInTx`); the engine reopens the decided deferral,
   adds the newly opened tools to the stored tool list, and answers the
   `checkpoint` call with `checkpointApprovedResult`. Abort settles it
   NOT_RESUMED as before.
3. **Any person who can resume approves it** — the resume's own gate, never a
   key or an agent.
4. **Seven days, then FAILED.** `approvalExpiresAt` is set to park + 7 days;
   the nightly proposal-expiry job settles an overdue checkpoint EXPIRED,
   clears its transcript and fails the run `tool_runner_checkpoint_expired`.

## Files

| File | Role |
| --- | --- |
| `src/lib/agentic/agent-flow.ts` | `checkpoint` kind, `flowSegments`, two refusals, `CompiledFlow.checkpoints` / `segmentTools`, render line |
| `src/lib/agentic/agent-profile.ts` | `CHECKPOINT` brake, false on every engine |
| `prisma/migrations/20261210200000_flow_checkpoint_deferral` | `kind`, `checkpointKey`, nullable `proposalId`, shape CHECK, one-way trigger covers the new columns |
| `src/lib/agentic/drivers/deferral-store.ts` | park target (proposal or checkpoint), approved-checkpoint count, readers validate the kind |
| `src/lib/agentic/tool-runner/checkpoint.ts` | the engine-supplied `checkpoint` tool and its approved answer |
| `src/lib/agentic/tool-runner/execute.ts` | segment narrowing, park expiry, resume adds the opened tools |
| `src/app-layer/usecases/workflow-runs.ts` | resume decides a waiting checkpoint in its claim |
| `src/app-layer/usecases/workflow-run-deferrals.ts` | expiry and retirement of checkpoint deferrals |
| `src/app-layer/jobs/agent-proposal-expiry.ts` | nightly expiry of overdue checkpoints |
| run page, flow editor, taxonomy, messages | the checkpoint notice and the fifth palette button |

## Decisions

- **Reuse the deferral table** rather than a second park table: one transcript
  store, one seal, one resume path (`openResume`), one clean-up.
- **Two deploys.** This one ships every reader and the migration with the
  brake off, so a CHECKPOINT row is never written while an older container
  could read it. The Tool Runner's `CHECKPOINT` entry flips in a pull request
  of its own, which is the rollback.
- **No new route, permission, enum or omission reason.** Narrowing by segment
  reuses `profileTools`; the hold-back is reported like any tool outside the
  profile.
- **`checkpoint` is answered once per checkpoint.** A call after every
  checkpoint is approved is a FAILED step, `NO_CHECKPOINT_REMAINS`, which the
  model reads; it never parks again.
