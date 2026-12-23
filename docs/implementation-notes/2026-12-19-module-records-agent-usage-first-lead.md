# 2026-12-19 — The owner's export screen, agents by module, and CRM's first lead (Inflect Business P12.3c)

**Commit:** `P12.3c feat(modules): owner export screen, agents by module, CRM first lead`

## Design

Three screens close P12's onboarding and exit steps. Each reads what the
server already decides and adds no rule of its own.

```
admin/modules
  ModuleRecordsSection   GET admin/module-exports/CRM|ERP|PM   (status, kinds, phase)
    ModuleExportRow      GET admin/module-exports/<M>?kind=…&cursor=…   every page
      collectModuleExport  -> one JSON file, or nothing

admin/ai-features
  ModuleAgentUsageSection  GET admin/module-agent-usage
    readModuleAgentUsage   AuditLog MCP_TOOL_INVOKED  (module tools, 30 days)
                           RegisteredAgentTool        (module tools, agent not retired)
                           AgentProposal              (sourceModule, 30 days, by status)

crm (home)
  CrmOverview  empty CRM -> "Add a lead" (crm/leads?new=1) / "Import customers"
```

The export section lists a module while its export is open, and also once its
window has closed, so an owner learns why the buttons went away. A download
names one kind and reads page after page until the server says there is no
next page, then saves `<module>-<kind>-<day>.json` holding the contract, the
kind, the time and every row.

"Agents by module" answers the request that a module plugs into the one agent
engine "including agentic usage": per module the workspace holds, how many of
its tools this build offers, how many agents hold one, how many calls were
made and what its proposals came to. The page sits beside the engine choice,
because those tools run on that engine.

## Files

| File | Role |
| --- | --- |
| `src/app/t/[tenantSlug]/(app)/admin/modules/module-export-file.ts` | reads every page of a kind, names and saves the file |
| `src/app/t/[tenantSlug]/(app)/admin/modules/ModuleRecordsSection.tsx`, `ModuleExportRow.tsx` | the section and one module's row |
| `src/app-layer/usecases/module-agent-usage.ts` | the counts per module |
| `src/app/api/t/[tenantSlug]/admin/module-agent-usage/route.ts` | `admin.view` |
| `src/app/t/[tenantSlug]/(app)/admin/ai-features/ModuleAgentUsageSection.tsx` | the section |
| `src/app/t/[tenantSlug]/(app)/crm/CrmOverview.tsx`, `crm/leads/*` | the first-lead offer and `?new=1` |
| `src/lib/modules/policy.ts`, `docs/inflect-business/ownership-map.json`, `src/lib/security/route-permissions.ts` | the new Platform root and its rule |

## Decisions

- **A partial file is never saved.** A file named for a kind is read as that
  kind's records. So a refusal, a server error, a page of the wrong shape,
  module or kind, a changed contract, a cursor seen before or more than
  `MODULE_EXPORT_MAX_PAGES` pages saves nothing and says why. The person tries
  again; the server's export is idempotent per page.
- **One read per module, written out.** The section reads CRM, ERP and PM
  through three named hooks in a `Record<GrantedModuleId, …>`, not a loop: a
  hook in a loop breaks React's rules, and the record makes a new module a
  type error here until it is listed.
- **Tool calls come from the audit trail.** The tool funnel already writes one
  hash-chained `MCP_TOOL_INVOKED` row per call, naming the tool. Counting
  those rows needs no new table and no new write in the funnel, and the
  `(tenantId, createdAt)` index bounds the read to the window.
- **Granted agents are standing authority, not window events.** The count is
  of agents, not retired, holding a module tool now. The read takes at most
  5,000 grants and says `truncated` past that rather than report a smaller
  number as the whole.
- **Counts only.** No agent, person, tool name, argument or proposal content
  leaves the read. Naming agents is the register's job, which module users do
  not get (U25).
- **`admin.view`, as the engine gate.** Every administrator reads the engine
  choice beside it; the counts reveal nothing the engine section does not.
- **The first lead is an offer, not a wizard.** An empty CRM shows two links,
  each only when the person holds its key; the lead form opens from
  `?new=1` only for a lead holder, and the parameter is removed when it
  closes, so a reload does not reopen it. A seller with neither key reads how
  leads arrive.
- **ERP's opening balances wait for its ledger.** ERP today is a synthetic
  preview with no ledger to post an opening balance to. The offer lands with
  the ledger phase, beside the balances it would write.
