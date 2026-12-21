# 2026-12-21 — Agent code execution, Step 7: Managed Agents runs code, and the evidence

**Commit:** see the pull request for Step 7's engine half (#6552).

## Design

Managed Agents gets `run_code` the way the Tool Runner has it, with nothing
new at Anthropic:

```
approval ── provisionApprovedProfileVersion ── agentToolsFor(catalogue + RUN_CODE_TOOL_DEFINITION)
                                                  → agent declares `run_code` (type custom)
run segment ── openCodeExecutionRun (binding, transport from env)
            ── keys: namesRunCode(profile) ∧ runsCode('managed-agents') ∧ codeExecutionDecisionFor
            ── toolRunnerToolsFor(invocation + codeExecution) → the same runnable as the Tool Runner
session custom call `run_code` → runGuardedTool → run_code's arm → Inflect's gateway
segment ends ── close(RUN_SETTLED | RUN_PARKED); handed on (takeover, resume) → RUN_PARKED
```

The agent at Anthropic only DECLARES the tool. The program never runs in
Anthropic's container: the call is a custom tool call, which comes back to
Inflect's funnel, and the request allowlist still refuses any tool that is not
`custom`.

The conformance suite gains a code half (`tests/helpers/driver-conformance-code.ts`)
with three engine-agnostic scenarios: a program reads this run's own result
named by its call id; an input naming a call from elsewhere is refused
`INPUT_NOT_THIS_RUN` with no sandbox made; a kill during a program settles the
run ABORTED, deletes the sandbox and closes its lease, and runs no program
after. `tests/integration/driver-conformance-code.test.ts` runs them for every
engine whose `RUNS_CODE` is true, over a real database, the real drivers, the
real kill switch and the fake gateway, with one fetch serving both models (the
Tool Runner's fake Messages API and the faux Managed Agents workspace).

## Files

| File | Role |
| --- | --- |
| `src/lib/agentic/code-execution/run-code-tool.ts` | `RUN_CODE_TOOL_DEFINITION` (name, description, schema) and `CODE_SANDBOX_PARKED_STATUSES`, shared by both engines |
| `src/app-layer/usecases/agent-profile-provision.ts` | The provisioning catalogue includes `run_code`, so a version naming it is expressible |
| `src/lib/agentic/managed-agents/execute.ts` | Opens the code run, offers the tool under the keys, closes the sandbox when the segment ends |
| `src/lib/agentic/tool-runner/execute.ts` | Reads the shared parked set |
| `src/lib/agentic/agent-profile.ts` | `RUNS_CODE['managed-agents'] = true` (its own commit); Flue stays false (D-CX-10) |
| `tests/helpers/managed-agents-faux.ts` | A scripted call may build its input from earlier call ids; `customCalls` lists them |
| `tests/helpers/driver-conformance-code.ts` | The code scenarios |
| `tests/integration/driver-conformance-code.test.ts` | The two adapters and the "every code engine has one" check |
| `docs/agent-code-execution-dpia.md` | The assessment of the processing, signed by the owner's merge |
| `src/lib/agentic/flue/skills/tool-result-analysis/` | The data-analysis skill, its evaluation set and the record the workflow made |
| `src/app-layer/usecases/agent-governance-reports.ts`, `report-definitions.ts`, `pack-document.ts` | The inventory's `codeExecutionGranted` and `inventory.agents_granted_code_execution` |

## Decisions

- **Flue is not offered `run_code` (D-CX-10, owner, 2026-12-20).** It runs
  only Inflect's own repository workflows and no profile, and none of them
  needs code. Offering it would have meant every Flue workflow of an agent
  granted the tool could run code, with no profile naming it.
- **A run handed on closes its sandbox as parked.** The continuation reconnects
  to the session, not to the sandbox, and opens its own; one sandbox per
  segment stays true. Results an earlier segment kept are not in the new
  segment's binding, so a program naming one is refused rather than staged.
  That is the fail-closed reading of D-CX-6, not a loss of data the model
  could not ask for again.
- **The refusal `PROFILE_CODE_NOT_RUNNABLE` is now unreachable** (every engine
  that runs a profile runs code) and is kept as the brake a revert of either
  flip restores; the unit suite tests it with `runsCode` mocked false.
- **The definition is shared, not copied.** Provisioning reads
  `RUN_CODE_TOOL_DEFINITION`, the object the tool itself is built from, so the
  agent's declared schema cannot drift from what the arm parses.
- **The assessment is its own document**, not a section of the harness
  scanner's: the processing, its data and its safeguards share nothing with the
  scanner's, and a separate document is reopened on its own triggers.
- **The skill's task cases are exact arithmetic over fixture rows**, each with
  the likely wrong answer forbidden (summing across currencies, counting an
  empty value as zero, a percentage over an empty population), because the
  record is made with no tools: the cases test what the skill teaches about
  stating a figure, not the tool call.
- **The inventory counts the grant, not the use.** A grant is one key of four;
  the definition says so, so the figure is never read as agents that ran code.
