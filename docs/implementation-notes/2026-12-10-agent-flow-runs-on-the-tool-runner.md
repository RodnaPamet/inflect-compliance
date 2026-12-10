# 2026-12-10 — agent-flow canvas 5.2: the Tool Runner runs drawn flows

**Commit:** see the pull request that adds this note (canvas 5.2).

## Design

Until now every engine refused a profile version carrying a drawn flow
(`RUNS_FLOWS`, false for all). The brake now applies per engine and per step
kind:

```
RUNS_FLOW_STEPS[driver][READ | PROPOSE | SYNTHESIS | SUBAGENT]
  tool-runner     true   true      true        false   (5.6 turns SUBAGENT on)
  every other     false  false     false       false
```

Admission (`assertEngineRunsProfiles`) and the worker's pinned path
(`resolvePinnedRunDefinition`) both ask `flowStepKindsNotRun`. A flow is
refused with `PROFILE_FLOW_NOT_RUNNABLE` while any of its step kinds is false
for the engine, and the refusal's details name those kinds (`stepKinds`).

A flow's steps now reach the model inside the operator's block, not in the run
message:

```
system:  preamble · skill catalogue · operator's block
                                        ├ instructions
                                        └ "The operator also drew the steps below…" 1. [READ] … 2. [SYNTHESIS] …
user:    run message (the platform's own lines only)
```

`operatorInstructionsLines` (`src/lib/agentic/operator-instructions.ts`) builds
the block. The Tool Runner's `systemBlocksFor`, Managed Agents'
`sessionSystemFor` and the Compiled panel all call it. The panel now shows both
halves the engine receives: the operator's block and the run message.

## Files

| File | Role |
| --- | --- |
| `src/lib/agentic/operator-instructions.ts` | the operator's block, shared by both engines and the preview |
| `src/lib/agentic/agent-profile.ts` | `RUNS_FLOW_STEPS`, `flowStepKindsNotRun` (replaces `RUNS_FLOWS` / `runsFlows`) |
| `src/lib/agentic/flue/run-message.ts` | no longer lists a flow's steps |
| `src/lib/agentic/tool-runner/params.ts`, `managed-agents/definition.ts` | build the block through the shared function |
| `src/app-layer/usecases/agent-profile-runs.ts` | admission and the worker ask per step; the preview gains `operatorBlock` |
| `src/app-layer/usecases/agent-profiles.ts`, Behaviour tab | `flowStepsNotRun` per version, so Test run is disabled only while the engine would refuse |
| `AgentFlowEditor.tsx` | the Compiled panel shows the operator's block and the run message |
| `docs/sub-processors.md` | the Anthropic row names the step labels |

## Decisions

- **Flows run first; the sub-agent step follows in 5.6** (owner, 2026-12-10).
  A flow with a `subagent` step is still refused by name, so no step is ever
  drawn and silently skipped.
- **The drawn steps ride in the operator's block** (owner, 2026-12-10). The
  labels are text the operator wrote. The run message's step list is the
  platform's own scaffolding, so the labels belonged inside the operator's fence,
  labelled as theirs. No flow version had ever run, so no recorded digest moves.
  A version with no flow gets its block exactly as before.
- **The flip is a commit of its own.** Reverting it turns flow runs off again
  without touching the shared block or the per-step brake.
- **Managed Agents performs no flow step yet.** Its system prompt already uses
  the shared block, so turning its entries on later is the brake alone, once a
  run of it has been proved.
- **Decided for later steps** (owner, 2026-12-10): the sub-agent step (5.6)
  will require a version's sub-agents and its `subagent` steps to match
  exactly; a checkpoint (5.1) will park the run through the deferral path and
  continue the same conversation when it is approved.
