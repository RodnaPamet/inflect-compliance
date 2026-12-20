# 2026-12-20 — Agent code execution, Step 4: the keys

**Commit:** see the pull request for branch `claude/focused-galileo-hv19z4`.

## Design

`docs/agent-code-execution-design.md`, Step 4. Four keys decide who is offered
`run_code`, and the brake (`CODE_EXECUTION_ACTIVE`, still `false`) still refuses
every call:

```
deployment   AGENT_CODE_EXECUTION       unset → the workspace decides; 1/true → on; anything else → veto
workspace    TenantSecuritySettings.codeExecutionEnabled (default off), one writer, an OWNER in person
agent        a run_code grant on the register
profile      the approved version names run_code, on an engine whose RUNS_CODE entry is true
──────────────────────────────────────────────────────────────────────────────
grant        grantAgentTool            CODE_EXECUTION_OFF while off
save/approve agent-profiles            CODE_EXECUTION_OFF · PROFILE_CODE_NOT_RUNNABLE
admission    resolveRunDefinition      CODE_EXECUTION_OFF · PROFILE_CODE_NOT_RUNNABLE
offer        tool-runner/execute       manifest gains run_code only with all four; else omission CODE_EXECUTION_OFF
call         run-code-tool             brake first, then the switch again, every call
```

The two halves of the switch are read by ONE function, `codeExecutionDecisionFor`
(`agent-switches-policy.ts`, the Managed Agents switch's twin, #5964), and the
column has ONE writer, `usecases/code-execution-switch.ts`.

## Files

| File | Role |
| --- | --- |
| `src/env.ts` | `AGENT_CODE_EXECUTION`, the deployment's override |
| `src/lib/agentic/agent-switches-policy.ts` | `codeExecutionDecisionFor`, the one reader |
| `src/lib/agentic/code-execution/switch.ts` | `CODE_EXECUTION_OFF`, its sentence and `assertCodeExecutionOn` |
| `prisma/schema/auth.prisma` + `prisma/migrations/20261220130000_code_execution_workspace_switch/` | The workspace column, additive |
| `src/app-layer/usecases/code-execution-switch.ts` | The one writer |
| `src/app/api/t/[tenantSlug]/admin/code-execution/route.ts` | GET `admin.view`, PUT `admin.tenant_lifecycle` |
| `src/app/t/[tenantSlug]/(app)/admin/ai-features/CodeExecutionSwitchSection.tsx` | The owner's control on Admin, AI features |
| `src/lib/mcp/tool-catalogue.ts` | `MCP_RUN_BOUND_TOOL_NAMES`, `isGrantableAgentTool`, the read class |
| `src/app-layer/usecases/agent-tool-exposure.ts` | The grant and the Tools tab's offer |
| `src/lib/agentic/agent-profile.ts` | `RUNS_CODE`, `runsCode`, `namesRunCode` |
| `src/app-layer/usecases/agent-profiles.ts` | Save, new version and approval; the Behaviour tab's options |
| `src/app-layer/usecases/agent-profile-runs.ts` | Admission and the worker's pinned definition |
| `src/lib/agentic/tool-runner/execute.ts` | The manifest addition and the named omission |
| `src/lib/agentic/engine-tools/offer-tools.ts` | `CODE_EXECUTION_OFF` as a `ToolOmissionReason` |
| `src/lib/agentic/code-execution/run-code-tool.ts` | The switch asked on every call |
| `src/lib/agentic/connect-wizard.ts` | Run-bound grants left out of the snippets |

## Decisions

- **Read class** (owner decision, 2026-12-20). Step 3 left two choices open:
  the tool's scope and its rung. It keeps `mcp:read`, autonomy 1 and
  READ_TENANT_DATA. A program can only compute over what the run's own read
  tools already returned, so it reaches nothing a read did not, and an agent
  limited to metadata is refused the grant by the existing data-scope check.
- **Run-bound, not an MCP tool.** `run_code` is never served at `/api/mcp`, so
  `MCP_TOOL_NAMES` and `MCP_TOOL_KEY_SCOPE` keep mirroring the registries
  exactly (`mcp-tools-use-shared-authz`, `mcp-tool-key-scopes`). A separate list
  and `isGrantableAgentTool` let the grant and the policy card accept it without
  `/api/mcp`, token exchange or receipts ever treating it as served.
- **Off refuses by name and keeps the set-up**, as the Managed Agents switch
  does. A new grant, a save, an approval, an admission and every call are
  refused `CODE_EXECUTION_OFF`; an existing grant and an approved version stay,
  so turning the switch back on restores exactly what was there. Revoking a
  grant is never refused.
- **The engine offers the tool, not the registry.** The Tool Runner adds it to
  the invocation's manifest only for a profile that names it, so a run with no
  profile is never offered a tool it could not have been told about. A profile
  naming it while the switch is off records the omission under its own reason:
  `PROFILE_TOOL_NOT_GRANTED` would have sent the reader to the register for a
  grant that exists.
- **The arm asks again on every call.** The offer is read once a segment; a
  toggle mid-run is honoured at the next call rather than the next segment.
- **`RUNS_CODE['tool-runner']` in its own commit.** Reverting that one commit is
  the rollback of the engine's admission, and is safe while the brake refuses
  every call.
