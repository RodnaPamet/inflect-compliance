# 2026-12-24 — Agent memory: starting facts

## Design

An agent with memory starts with nothing and learns only from its own runs. Owner
decision D-MEM-12 lets one person give one agent its first facts: 1 to 50 at a
time, one a line, at most 300 characters each, one kind for the whole list.

```
Memory page dialog
  → POST …/admin/agents/:id/memories/starting-facts/preview   stores nothing
       readStartingFactsTerms   agent, switch, guard mode, approved version
       screenMemoryFacts        the checks a learned fact passes
       already held / repeated / does it fit
  → POST …/admin/agents/:id/memories/starting-facts           profileVersion, peopleConfirmed
       the same checks again on the text received
       changed → 409 STARTING_FACTS_CHANGED with the new preview, nothing written
       same    → storeMemories (terms read again after the advisory lock)
                 audit AGENT_STARTING_FACTS_ADDED
```

`writeExtractedMemories` was split. Its body is now `storeMemories`, which embeds,
dedupes, holds the limit, inserts and audits, and decides nothing about who may
write. Each of the two callers passes its own `admit`: a run's lease and status, or
a person's terms.

The checks moved out of `tool-runner/remember.ts` into
`services/agent-memory-fact-checks.ts`, so a run and a person get the same answer.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261224110000_agent_memory_starting_facts/` | `AgentMemory.addedByUserId` and the CHECK `AgentMemory_added_by_a_person` |
| `src/lib/agentic/memory/starting-facts.ts` | Limits, refusal codes, the preview's shape, `parseFactLines`; pure, shared with the dialog |
| `src/app-layer/services/agent-memory-fact-checks.ts` | `screenMemoryFacts`: every check on a fact, for a run and a person |
| `src/app-layer/services/agent-memory-embedding.ts` | `memoryEmbeddingRevisionNow`: whether a fact could be stored now, without sending text |
| `src/app-layer/repositories/AgentMemoryRepository.ts` | Writes the person and the provenance; `findCurrentByIds` leaves a person's facts out |
| `src/app-layer/usecases/agent-memory.ts` | `previewStartingFacts`, `addStartingFacts`, `listStartingFactsTargets`, `storeMemories` |
| `src/lib/agentic/tool-runner/remember.ts` | Calls the shared checks and counts what they refused |
| `src/app/api/t/[tenantSlug]/admin/agents/[agentId]/memories/starting-facts/` | The two routes, `agent_memory.manage` |
| `src/lib/security/route-permissions.ts` | Their rule, above the register's catch-all |
| `src/app/t/[tenantSlug]/(app)/agents/memory/` | The dialog, and who added a fact |

## Decisions

- **One person, no second approver** (owner). A preference one person writes shapes
  later runs for everybody who runs the agent. What limits it: recalled text is
  data and never widens the tools, the workspace's switch and the approved version
  decide whether it is read, and every addition is audited and shown with a name.
- **The existing key, not a new one.** `agent_memory.manage` already decides what an
  agent may no longer know. A person who may delete every memory of an agent holds
  no less authority than one who adds a fact.
- **The confirm trusts nothing.** It takes the text again and runs every check
  again. A client that skips the preview gains nothing. When something moved, the
  answer is a 409 that carries the new preview, so the person reads the new list
  and decides again. The route answers it rather than throwing, so no fact's text
  is on an error path.
- **The preview refuses with codes, never rules.** Naming the rule that caught a
  fact would tell somebody how to reword it.
- **A run never replaces a person's fact.** Otherwise text a run read could retire
  what a person wrote. The cost is that both facts may stand side by side until the
  person deletes theirs.
- **All or nothing at the limit.** A run's write leaves out what does not fit. A
  person confirmed a list, so part of it would not be what they confirmed.
- **The person confirms the people rule.** Extraction has a model that marks a fact
  as being about a person. A pasted list has none, so a name with no address is not
  refused; the person confirms there is none.
- **A person's fact takes the place of a learned copy.** Answering "already held"
  would leave the fact on the run's expiry, open to the next run's replacement,
  while the person believes it is kept for the full time.
- **Audit mode refuses the whole list.** With the guard only recording, a flagged
  fact reads as clean, as it does for remember.
- **`addedByUserId` has no foreign key.** The fact outlives the account. An erasure
  deletes facts about the person and keeps the ones they added.
- **Drafts are allowed.** An agent can be prepared before it goes into service. The
  approved version must still use memory, or no run would read the facts.
- **Deploy order.** The column is nullable and the CHECK admits every row the
  previous build writes, so both builds can run side by side. Rollback is to revert
  the application; the migration's header has the statements that remove the
  column.
