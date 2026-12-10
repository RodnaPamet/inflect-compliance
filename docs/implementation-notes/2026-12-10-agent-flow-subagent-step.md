# 2026-12-10 — agent-flow canvas 5.6: a sub-agent step names the version's own sub-agent

**Commit:** see the pull request that adds this note (canvas 5.6).

## Design

A drawn flow's `subagent` step used to name another agent's profile
(`profileRef`), and no engine ran it. It now names one of the profile
version's OWN inline sub-agents (Step 2e), which the Tool Runner already runs
through its `delegate` tool:

```
flow node   { key, kind: 'subagent', label, subagent: 'rater' }
                                                  │  exact match
version     subagents: [{ name: 'rater', instructions, toolNames ⊆ flow tools, … }]
                                                  │
run         operator's block: "2. [SUBAGENT] Rate each risk (sub-agent: rater)"
            delegate({ subagent: 'rater', task })  ← the same word
```

The rule that held a flow and sub-agents apart (`SUBAGENTS_WITH_FLOW`) is
replaced by the owner's exact match (2026-12-10). A version may carry both
only when every sub-agent is named by a `subagent` step and every such step
names one of them. `checkFlowSubagentMatch` (pure, in `agent-flow.ts`) is
asked at save, at approval, by the run's compile (`compileProfileDefinition`)
and by the editor's diagnostics.

The brake is the same as in 5.2: `RUNS_FLOW_STEPS['tool-runner'].SUBAGENT` is
flipped to true in its own commit, so reverting that commit refuses such flows
by name again (`PROFILE_FLOW_NOT_RUNNABLE`, `stepKinds: ['SUBAGENT']`).

## Files

| File | Role |
| --- | --- |
| `src/lib/agentic/agent-flow.ts` | The node takes `subagent` (or the retired `profileRef`), exactly one (`FLOW_SUBAGENT_TARGET`); `checkFlowSubagentMatch`; the spec step carries `subagent`; the rendered step names it |
| `src/lib/agentic/agent-profile.ts` | `flowStepKindsNotRun` never runs a SUBAGENT step with no sub-agent name; the flip |
| `src/app-layer/usecases/agent-profiles.ts` | The exact match at save and approval; the profile-reference checks and picker read removed |
| `src/app-layer/usecases/agent-profile-runs.ts` | The compile accepts a flow with sub-agents when they match |
| `src/app-layer/schemas/agent-profile.schemas.ts` | The never-both refusal removed from the request schema |
| `src/lib/processes/agent-flow/agent-flow-document.ts` | Draft nodes carry `subagent`; diagnostics name an unknown, unnamed or out-of-flow sub-agent; the save body carries the version's sub-agents |
| `src/components/processes/agent-flow/AgentFlowEditor.tsx`, flow `page.tsx` | The picker lists the opened version's own sub-agents |
| `BehaviourEditorSheet.tsx` | Sub-agents are shown and sent beside a flow |

## Decisions

- **A step stored before 5.6 still reads.** Refusing the old shape in
  `checkAgentFlow` would make such a version unreadable, so its reviewer would
  see nothing and the run path would fail as "unavailable" rather than by name.
  The node keeps an optional `profileRef`. No writer accepts it
  (`FLOW_SUBAGENT_PROFILE_RETIRED`, at save), approval refuses it by the same
  name, and `flowStepKindsNotRun` runs it on no engine whatever the table says.
  The compile lets this one mismatch through so admission refuses it by name.
- **A sub-agent's tools are the flow's tools.** With a flow, the version's
  `toolNames` are derived from the read and propose steps, and a sub-agent's
  tools stay a subset of the version's. So the parent is offered exactly its
  drawn steps' tools, and a sub-agent can never reach a tool the flow does not
  draw. To give a sub-agent a tool, draw a step that uses it. The editor names
  the conflict before a save (`SUBAGENT_TOOL_NOT_IN_VERSION`).
- **Sub-agents are written on the Behaviour tab, picked on the canvas.** The
  canvas does not author sub-agent instructions. Its save carries the opened
  version's sub-agents through whole (`FlowVersionBase.subagents`), so a flow
  edit never drops them.
- **`listFlowSubagentOptions` is gone.** It read other profiles for a target
  that no engine runs. The picker needs no read of its own: the version view
  already carries the sub-agents.
- **The hash is unchanged.** Content-hash domain 2 already covers `flowJson`
  and `subagentsJson` together, so no hash or run pin moves.
