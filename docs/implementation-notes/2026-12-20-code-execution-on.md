# 2026-12-20 — Agent code execution, Step 6: turned on for the Tool Runner

**Commits:** the six commits of the Step 6 pull request (#6552).

## Design

Step 6 released the capability on the Tool Runner. It flips two source constants,
each in its own commit so that reverting that commit is its rollback:

- `KILL_DELETES_SANDBOXES_ACTIVE = true` (owner decision D-CX-5): a kill deletes
  the sandboxes it reaches.
- `CODE_EXECUTION_ACTIVE = true`: the `run_code` arm stops refusing every call.

Between them it adds a plan term and fixes two defects in the kill switch that
only became reachable once a kill deletes something.

```
engageKillSwitch
  tx: kill row + AGENT_KILL_ENGAGED + spending suspensions + bell   (5 s timeout)
  commit
  sweepSandboxesAfterCommit (never throws)
    tx: read leases (agent kill: code leases whose run is the agent's)
    no tx: deleteSandbox(name) per lease, waiting up to 30 s for absence
    tx: AGENT_KILL_SANDBOX_SWEEP with the counts and the coverage
```

The run whose exec was held open sees its stream end with an error. The Tool
Runner reads the kill after the call and settles the run ABORTED. The run's close
then finds the sandbox absent and closes its lease.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/integrations/openshell-sandbox-leases.ts` | The sweep takes a context, reads in its own transaction and deletes outside any; an agent kill lists that agent's code leases |
| `src/app-layer/usecases/agent-kill-switch.ts` | The sweep and its audit row move after the kill's commit |
| `src/lib/agentic/openshell/kill-deletes-sandboxes.ts` | D-CX-5: `true` |
| `src/lib/billing/entitlements.ts` | `codeExecution` entitlement: PRO and ENTERPRISE |
| `src/lib/agentic/agent-switches.ts`, `agent-switches-policy.ts` | `resolveCodeExecutionSwitch`, with the plan as a term of the one reader |
| `src/app-layer/usecases/code-execution-switch.ts` | Refuses turning it on where the plan excludes it |
| `src/app/t/[tenantSlug]/(app)/admin/ai-features/CodeExecutionSwitchSection.tsx` | Says which plans include it |
| `src/lib/agentic/code-execution/brake.ts` | The brake: `true` |
| `tests/helpers/fake-openshell-gateway.ts` | A `hang` program, held open until its sandbox is deleted |
| `tests/integration/code-execution-kill-and-capacity.test.ts` | The done-when, through the real Tool Runner |

## Decisions

- **The sweep left the kill's transaction.** It ran inside it since #4568. A
  delete waits up to `SANDBOX_DELETION_WAIT_MS` (30 s) for absence, and the
  kill's interactive transaction times out at 5 s. While the flag was false
  nothing was deleted and this never showed. With the flag on, a slow gateway
  would have expired the transaction and rolled back the kill row. The stop
  control would have lost to its own cleanup. The sweep now takes a
  `RequestContext` rather than a client, so it cannot be handed a transaction.
  The proof test gives the TENANT kill a 6-second deleter: the kill must still
  commit.
- **An agent kill reaches that agent's code sandboxes.** Until now an AGENT kill
  returned `agent-scoped-no-subjects`, because no lease named an agent. A code
  lease names its run, and a run names its agent, so the attribution exists.
  A collector's lease still names no agent. The coverage value
  (`agent-code-sandboxes-only`) says so, rather than reading as "every sandbox
  of the agent". The old value stays in the union for the audit rows that
  carry it.
- **The plan sits below the veto and above the operator's ON.** A deployment
  that turns the capability on for every workspace does not give it to a plan
  that does not include it: the plan is a commercial right. Self-hosted
  resolves to ENTERPRISE with no query. The plan is read in the switch's one
  reader, so every surface (grant, profile, admission, offer, arm) inherits it
  and the single-reader guard stays true. Turning the switch off is always
  allowed, so a workspace that moved to a smaller plan can clear its stored
  choice.
- **The done-when is an integration test, not a browser spec** (owner decision).
  The run and the kill happen in different requests. The harness has no
  Messages API faux, and the property is about the engine, the kill switch and
  the database, not the page. It uses the fake gateway that the real gRPC
  transport talks to.
- **Capacity stays 2 and 1.** "A second workspace's call is refused" holds when
  the deployment's two sandboxes are taken; the test pins both constants.
- **The budget is the operator's act.** The README records 25 USD (D-CX-4); the
  operator raises it when this merges, so it is never wider than the work.
