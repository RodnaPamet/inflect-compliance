# 2026-12-21 — Agent memory, Step 5: recall

## Design

`recall_memory` is the second run-bound tool, beside `run_code`. An engine
that runs profiles builds a binding per run segment (`memoryRecallForRun`),
and `allReadTools` appends its tool to the read surface, so every call goes
through `runReadTool` with the same gates as any read tool: the manifest, the
grant, the policy card, the autonomy rung, the permission key
(`agent_memory.recall`), the guard and the provenance block.

```
version names recall_memory + mode RECALL*      (checked at save and approval)
        │
        ▼
engine (Tool Runner / Managed Agents) ── memoryRecallForRun
        │  workspace switch on now?  yes → manifest gets recall_memory
        │                            no  → binding.withheld = MEMORY_OFF
        ▼
offerToolSet → runGuardedTool → runReadTool → binding.tool.run
        │                                        │ switch asked again
        │                                        │ seed run's ids from the ledger
        │                                        │ recallAgentMemories(ctx.agentId, version kinds)
        │                                        │ cut to the run's 50
        ▼
binding.aroundCall: released ids count; ledger step output = { recalledMemoryIds }
```

## Files

| File | Role |
| --- | --- |
| `src/lib/mcp/tool-catalogue.ts` | `RECALL_MEMORY_TOOL` joins `MCP_RUN_BOUND_TOOL_NAMES`; `RUN_CODE_TOOL` named |
| `src/lib/agentic/memory/recall-tool-shape.ts` | Name, description, schema, limits; the provisioning descriptor |
| `src/lib/agentic/memory/recall-binding-types.ts` | The binding's type, for `McpInvocation` |
| `src/lib/agentic/memory/recall-tool.ts` | The arm: switch per call, run limit, ledger seed; `memoryRecallForRun` |
| `src/app-layer/usecases/agent-memory.ts` | `recallAgentMemories` |
| `src/lib/agentic/memory/profile-memory.ts` | `checkProfileMemoryTools` |
| `src/lib/agentic/agent-profile.ts` | `RUNS_MEMORY_RECALL`; `namesRunCode` reads `run_code` only |
| `src/lib/agentic/tool-runner/execute.ts`, `managed-agents/execute.ts` | Bind and offer |
| `src/lib/agentic/engine-tools/offer-tools.ts`, `tool-runner/tools.ts` | Call scope, `MEMORY_OFF` omission, ledger output |
| `src/app-layer/usecases/agent-profile-provision.ts` | Managed Agents catalogue carries the descriptor |

## Decisions

- **Granted, not implied** (owner decision). The version names the tool, so
  provisioning, the grant check and the editor's picker need no special case,
  and the funnel needs no exception. The two settings must agree, refused by
  name in either direction.
- **Every consumer of `isRunBoundTool` that meant code was narrowed** to
  `RUN_CODE_TOOL` (`namesRunCode`, the grant switch, the editor's code option,
  the Tools tab's "code off" label). `recall_memory` is grantable whatever the
  code switch says; the memory switch is asked at run time only, as D-MEM-5's
  veto takes away and never refuses set-up.
- **The per-run limit is counted from released answers and seeded from the
  ledger**, because a Tool Runner segment can be retried, continued or resumed
  with a fresh binding. The step output carries ids only; the text stays in
  the encrypted store. A ledger with more than 200 recall steps reads as at
  the limit rather than counted in part.
- **Distinct memories, not calls.** A memory the run was already given passes
  without counting, so re-asking is cheap; a call that would pass 50 returns
  what fits and says so.
- **Managed Agents agents provisioned before this step** do not carry the tool;
  a version that names it is provisioned with it at its approval.
