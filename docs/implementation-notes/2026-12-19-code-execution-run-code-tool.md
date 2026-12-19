# 2026-12-19 — Agent code execution, Step 3: the `run_code` tool

**Commit:** see the pull request for branch `claude/code-exec-step3-run-code`.

## Design

`docs/agent-code-execution-design.md`, Step 3, and owner decision D-CX-6
(2026-12-19, the proposed default: only this run's own tool results go in).

```
engine ── offerToolSet ── aroundCall (keep the guarded text, name the step)
                              └─ runGuardedTool ── runReadTool (gate, audit) ── run_code arm
arm: brake ─ inputs (kept? ledger DONE TOOL_CALL? CLEAN?) ─ staging bounds
     ─ session.exec (first: earlier sandbox swept ─ capacity claim ─ gateway start ─ create ─ lease ─ SANDBOX_CREATED)
     ─ lifetime ─ code-runner run (60 s, 64 KiB per stream) ─ code-runner collect ─ artefacts (encrypted) ─ result
result ── injection + secret scans (the guard, as a read) ── model
settle / park ── CodeExecutionRun.close ── session.close (no-op without a sandbox)
```

The tool is not in `READ_TOOLS`. It rides an invocation the way external tools
do: `McpInvocation.codeExecution` carries a per-run binding, and
`allReadTools` appends its tool. So the direct MCP route never sees it, and an
engine run sees it only as loadable when the manifest (`offeredTools`) lists it
and the register grants it, which is Step 4.

## Files

| File | Role |
| --- | --- |
| `src/lib/agentic/code-execution/brake.ts` | `CODE_EXECUTION_ACTIVE = false`, the brake |
| `src/lib/agentic/code-execution/run-code-tool.ts` | The tool, the arm, the kept results, `openCodeExecutionRun` |
| `src/lib/agentic/code-execution/binding-types.ts` | The invocation's binding, types only |
| `src/lib/agentic/code-execution/capacity.ts` | The claim and its release |
| `src/lib/agentic/code-execution/from-env.ts` | The transport and the gateway start from the environment |
| `src/lib/agentic/code-execution/session.ts` | `beforeCreate` / `afterCreateFailed` hooks, `createdAtMs`, `closed` |
| `src/app-layer/integrations/code-execution-artefacts.ts` | The artefact table's one writer, and its read |
| `src/lib/mcp/authorize.ts`, `src/lib/mcp/tools/registry.ts` | `codeExecution` on the invocation; the tool joins the read surface |
| `src/lib/agentic/engine-tools/offer-tools.ts` | Every offered call goes through `aroundCall` when the binding is present |
| `src/lib/agentic/tool-runner/execute.ts` | Builds the binding per segment, closes it at settle or park |
| `prisma/migrations/20261219210000_code_execution_run_code/` | The artefact table, the claim column, the two SECURITY DEFINER functions |
| `tests/helpers/fake-openshell-gateway.ts` | The image's `code-runner run` / `collect` verbs |

## Decisions

- **An input names the call by `toolUseId`, not by a ledger seq.** The model
  never sees a seq; it holds the call ids. The engine's origin resolver gives
  the seq the call is recorded at, and the arm checks the LEDGER row there
  (DONE `TOOL_CALL`, same tool, verdict CLEAN). "Another run's", "another
  tenant's" and "unknown" are one refusal, `INPUT_NOT_THIS_RUN`: naming which
  would tell a run about a run it cannot see.
- **The result text is kept in memory, not in the ledger.** The Tool Runner
  deliberately records arguments and never results ("the result is tenant
  content"). Adding results to `WorkflowStep.outputJson` would change what
  the ledger holds for every call of every run to serve a tool no one can use
  yet. The cost: a retried segment cannot name an earlier segment's result.
  At most 200 kept per segment, each at most 1 MiB (bigger ones refuse
  `INPUT_TOO_LARGE` by name).
- **An input file is `{ "tool", "text" }`, the exact text the model read**,
  provenance banner included. Splitting the banner off would be a second
  reader of the funnel's wire format.
- **Capacity is a claim column plus leases, counted by a SECURITY DEFINER
  function**, the hosted Managed Agents shape. A lease exists only after the
  create, and the claim is taken before the gateway start, so the count is
  runs with a live code lease OR RUNNING with a claim under 180 s. A failed
  start or create releases the claim; a sandbox whose delete was not confirmed
  keeps its slot through its lease, because it still occupies the gateway.
- **The claim needs the run lease.** Code runs only on the worker, which holds
  one; an inline run is refused `RUN_NOT_HELD` rather than run uncounted.
- **The capacity function writes `WorkflowRun` outside `updateRun`.** As the
  hosted claim does: it checks the lease token itself, and the column is
  nothing the run's own writes touch.
- **The lifetime is one clock.** The session stamps `createdAtMs` with the
  arm's clock. A spent lifetime deletes the sandbox and refuses every later
  call of the segment; it does not make a second sandbox.
- **Duplicate artefacts are not stored.** `/work/out` persists across calls, so
  `collect` returns earlier files again; one with the same name and digest as
  an artefact the run holds is named, not stored.
- **Scope and rung.** The tool's resource scope is the capability gate's own
  (`mcp:read`) and its rung the read class's, since it reads nothing of the
  tenant beyond what the run already holds. Step 4 decides who may hold it.
- **Only the Tool Runner binds it.** Managed Agents and Flue are Step 7. A
  segment that throws leaves its sandbox to the next segment and the
  reconciliation, as Step 2 designed.
- **Readers before writers.** The new column and table are read by nothing an
  older client selects, and no writer is reachable while the brake is false.
