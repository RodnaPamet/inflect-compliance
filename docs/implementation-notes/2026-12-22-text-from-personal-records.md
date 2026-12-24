# 2026-12-22 — Text written from a person's own records

## Design

Most of what an agent reads is the workspace's: everybody holding a tool's key
reads the same rows. Two sources are not. A module's records can be one
person's alone (a CRM account made private is its owner's, the workspace's
OWNER included), and Microsoft Work IQ answers with one member's mail and
files. A model repeats what it read, so the text a run or an assistant turn
records carries those records into places whose gate was never asked about them:
the decision log, the run page, a program's files, another person's run through
memory, an outside telemetry sink.

One rule covers them. Text written after such a read is shown to the person it
was read for; everybody else sees the record of it, with the text withheld and
said to be.

```
read tool ─▶ funnel (runReadTool)
               │ module tool / Work IQ tool / a list_tasks result with a module's task
               ▼
          recordPersonalRead ─▶ WorkflowRun.readPersonalData = true   (then release the result)
               │
               └─▶ invocation flag ─▶ AiDecisionLog.readPersonalData  (assistant turn, at insert)

readers ─▶ services/personal-run-text.ts
             runsWithheldFrom(db, ctx, runIds)      run list, page, steps, files, ad-hoc answer, decision log
             assistantTurnWithheldFrom(ctx, row)    decision log
             runsWithPersonalData(db, tenant, ids)  remember pass, Agent 365 export
```

Separately, `get_tenant_context` filters its recent audit entries by the domain
of the entity they name. It now drops every entry about a module's record, and
an entity its map does not name needs `admin.view`.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261222150000_run_and_decision_read_personal_data/` | The two columns, the run's one-way trigger, the decision log's trigger with the new column |
| `src/lib/mcp/personal-reads.ts` | Which reads count, and recording one |
| `src/lib/mcp/tools/registry.ts` | The funnel records before it releases |
| `src/app-layer/services/personal-run-text.ts` | Who may read the text |
| `src/app-layer/usecases/task-module-membership.ts` | Whether a task list holds a module's task |
| `src/app-layer/usecases/{ai-decision-log,workflow-runs,workflow-run-steps,ad-hoc-question-result,agent-run-code,agent-365-telemetry-export}.ts` | The readers |
| `src/lib/agentic/run-step-projection.ts` | A step without its text |
| `src/lib/agentic/memory/remember-rules.ts`, `tool-runner/remember.ts` | Such a run remembers nothing |
| `src/lib/mcp/tools/dashboard-redaction.ts` | Which audit entries `get_tenant_context` returns |

## Decisions

- **The whole tool counts, not the record.** Whether the account a tool returned
  was private is known only to the module, and it can become private later. A
  module's read tool marks the run whatever it returned.
- **`list_tasks` is judged by its result.** It is the one general read tool that
  returns module rows beside the workspace's own. Marking every call of it would
  withhold most runs of a workspace that holds no module.
- **The mark is written before the result is released, and a failed mark refuses
  the call.** Marking afterwards leaves a window in which a run that dies holds
  text nobody would withhold.
- **Rows are never rewritten.** The decision log is append-only, so the columns
  are nullable with no backfill, and the reader decides what an old row means. A
  row from before 2026-12-13, the day the first module table and the first Work
  IQ read shipped, is shown. A later run is judged by the tools its step ledger
  names; a later assistant row, which has no ledger, is shown only to whoever
  asked. That withholds some answers that read nothing personal, which is the
  side to be wrong on.
- **A turn with history is marked in a workspace that holds a module.** Nothing
  sent back with an earlier answer says what that answer read.
- **The reader is the person, not a role.** Module visibility gives an OWNER no
  way round a private record, so the run's text gives none either. A key reads
  only the runs that key started.
- **A run's error message stays visible.** It is how an operator learns why a
  run stopped. A step's own error text is withheld with the step.
- **The remember pass is skipped, not trimmed.** Leaving a tool's results out of
  the material does not help while the run's final answer is part of it.
- **Module audit entries are dropped, not mapped to the module's read key.** An
  entry's details can name a record that is its owner's alone, the entry cannot
  say so, and code outside a module may not read the module's tables to ask.
- **The evidence bodies and digests do not move.** They count decision rows and
  never held a summary, so the column is not part of a fact.
