# 2026-12-21 — Agent memory, Step 9: the Memory page

## Design

The usecases to read and delete an agent's memories existed since Step 1 but
had no route or page. Step 9 adds them, as decision D-MEM-4 asked: one page
under the agent register's Views menu, read and delete one or all, no editing.

```
/t/:slug/agents/memory            page.tsx (agent_memory.view, else ForbiddenPage)
  index   ← listAgentsWithMemories (server, counts only)
  ?agent= → AgentMemorySheet
              GET    …/admin/agents/:id/memories[?history=1]   audited AGENT_MEMORIES_READ
              DELETE …/admin/agents/:id/memories/:memoryId     undo toast, AGENT_MEMORY_DELETED
              DELETE …/admin/agents/:id/memories               typed name, AGENT_MEMORIES_WIPED
           → after a delete, GET …/admin/agents/memories refreshes the counts
```

## Files

| File | Role |
| --- | --- |
| `src/app-layer/repositories/AgentMemoryRepository.ts` | `countByAgent`: two bounded `groupBy`s (all, live) |
| `src/app-layer/usecases/agent-memory.ts` | `listAgentsWithMemories`; the read audit and subject names in `listAgentMemories` |
| `src/app/api/t/[tenantSlug]/admin/agents/memories/route.ts` | The index |
| `src/app/api/t/[tenantSlug]/admin/agents/[agentId]/memories/route.ts` | One agent's memories; delete all |
| `src/app/api/t/[tenantSlug]/admin/agents/[agentId]/memories/[memoryId]/route.ts` | Delete one |
| `src/lib/security/route-permissions.ts` | Three rules above the register catch-all |
| `src/lib/auth/guard.ts` | `memories` in `AGENT_ADMIN_API_STATIC_SEGMENTS` |
| `src/app/t/[tenantSlug]/(app)/agents/memory/*` | Page, index client, sheet, filter defs, wire helpers |
| `src/app/t/[tenantSlug]/(app)/agents/AgentsViewsMenu.tsx` | The Memory entry (`canReadMemories`) |

## Decisions

- **Agents table plus side sheet** (owner, 2026-12-21), so "one list per
  agent" is one click from an overview of who remembers what.
- **Each read of one agent's memories is audited** (owner, 2026-12-21): the
  text can name people. The row carries the agent, the count, whether history
  was asked and `truncated`; never the text. The index reads counts only and is
  not audited.
- **Its own key throughout.** The routes, the page and the menu entry ask
  `agent_memory.view` / `.manage`, not the register key. The routes needed
  rules above the register's catch-all, and `memories` had to join the static
  segments, or the one-agent GET rule (view key) matched
  `/admin/agents/memories` first and an AUDITOR's edge allowance for
  `/admin/agents/[agentId]` would have reached it.
- **The menu entry defaults to `canInvestigate`**, as `canReadReports` does:
  the built-in roles holding the register key are the ones holding
  `agent_memory.view`. The register and the Memory page pass the key itself.
- **Subjects by name, never by id.** `listAgentMemories` resolves
  `subjectUserId` to the member's name in one read; somebody no longer a member
  shows as such, not as an id.
- **The roadmap's "veto on Admin → Security" was already built** in Step 2, on
  Admin → AI features; the line was corrected rather than a second switch added.
