# 2026-12-24 — Download what an agent remembers

## Design

`GET …/admin/agents/:agentId/memories/export` returns one agent's memories in use
as a CSV file (`exportAgentMemories`, owner decision D-MEM-13). It reads through
the same repository call as the Memory page and builds each row with the same
`memoryViewOf`, so the page and the file cannot disagree about a name or a state.
The sheet fetches the file and saves it, so a refusal is shown in words.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/agent-memory.ts` | `exportAgentMemories`, `memoryViewOf` |
| `src/app/api/t/[tenantSlug]/admin/agents/[agentId]/memories/export/route.ts` | The route, `agent_memory.view` |
| `src/lib/security/route-permissions.ts` | Its rule, above the register's catch-all |
| `src/app/t/[tenantSlug]/(app)/agents/memory/AgentMemorySheet.tsx` | The Download button |
| `src/lib/save-blob.ts` | The browser's save step, which three other files had copied |

## Decisions

- **The key that reads, plus a person.** Reading already shows the same text. A
  file leaves the product, so somebody has to have taken it: a key, an agent and
  a job are refused, although a run can carry its principal's permissions.
- **Memories in use only.** The live limit is 500 and the read holds 500, so the
  file is always whole. With the replaced and expired ones it might not be.
- **One audit row, `AGENT_MEMORIES_EXPORTED`,** not a read row as well. It names
  the agent and the count, never the text.
- **CSV, not Excel.** One flat table needs no sheets, and `toCsv` already keeps a
  cell from running as a formula.
- **No user id in the file.** A former member reads as on the page.
- **The copy outlives every deletion.** No expiry, delete or erasure reaches a
  downloaded file, so each download is audited, and the user guide, `docs/dsar.md`
  and the erasure runbook say who is responsible for it.
- **The button waits for a pending delete.** A delete leaves the browser only when
  its Undo window closes, so a file taken before that would hold the memory.
- **Loading a file back in is not built.** Starting facts take a list of
  sentences, through checks that decide each one again.
