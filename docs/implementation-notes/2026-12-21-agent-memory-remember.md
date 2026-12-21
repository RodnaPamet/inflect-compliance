# 2026-12-21 — Agent memory, Step 6: remember

## Design

After the parent's loop of a Tool Runner run ends as a COMPLETED run does, and
before the run settles, a run whose profile version remembers
(`RECALL_AND_REMEMBER`) extracts short facts from what it saw and writes them
as its agent's memories. The shape is mem0's two calls:

```
final conversation ─▶ buildRememberMaterial ─▶ EXTRACT (run's model) ─▶ facts
   facts ─▶ kinds ─▶ both guards ─▶ people (one ACTIVE member, or drop)
         ─▶ readRememberNeighbours (embed as queries, rank the agent's live memories)
         ─▶ DECIDE (only when a fact has neighbours: ADD / SUPERSEDE / NONE)
         ─▶ writeExtractedMemories (the one writer)
```

Tool results are never kept after a run: they live in the conversation the
engine holds and in a checkpoint cleared at settle. So remember runs inside the
engine, in the place compaction's extra call already occupies, over the
conversation the engine still holds (which carries every result the guard let
through, deferred and continued turns included), with the run's own client and
model. Nothing new goes to a new party and no transcript is stored.

## Files

| File | Role |
| --- | --- |
| `src/lib/agentic/memory/remember-rules.ts` | Pure rules: whether a run remembers, the material, the two strict answers, people, the decisions |
| `src/lib/agentic/memory/remember-brake.ts` | `AGENT_MEMORY_REMEMBER_ACTIVE`, released in its own commit |
| `src/lib/agentic/tool-runner/remember.ts` | The pass: the two calls (gated, charged and recorded like any model call), the guards, people, neighbours, the write |
| `src/lib/agentic/tool-runner/execute.ts` | `runModelLoop` returns the final conversation; the pass runs before settlement |
| `src/lib/agentic/tool-runner/params.ts` | The two instructions and `rememberParams` |
| `src/app-layer/usecases/agent-memory.ts` | `readRememberNeighbours` |
| `src/app-layer/services/agent-memory-people.ts` | `membersByEmail`: addresses to ACTIVE members by the keyed lookup hash |
| `src/app-layer/services/agent-memory-embedding.ts` | `embedMemoryQueries` |
| `src/lib/agentic/agent-profile.ts`, `src/app-layer/usecases/agent-profile-runs.ts` | `RUNS_MEMORY_REMEMBER` and `PROFILE_MEMORY_REMEMBER_NOT_RUNNABLE` |
| `src/lib/observability/integration-metrics.ts` | `agent_memory.remember` { outcome, reason } |

## Decisions

- **Owner decision D-MEM-8.** The Tool Runner alone remembers; a Managed Agents
  version that remembers is refused at admission by name. A fact may name a
  person only by address and is kept only with the one ACTIVE member it
  belongs to (`subjectUserId`, so Step 8's erasure finds it); every other fact
  naming a person is dropped. A Test run and an A2A-started run never remember.
- **Remember never changes how a run settles, except through a kill.** It
  starts only when the run's steps and tokens left cover its worst case (both
  output budgets and a generous input estimate), so it is never what crosses a
  cap. A kill read before or after one of its calls latches like any model
  call's and the run settles as a kill. Every other failure skips the write.
- **Facts are dropped, never redacted.** The guard flags and does not rewrite,
  so any verdict but CLEAN drops the fact, and every stored fact is CLEAN.
- **No output summary on the decision rows.** The Art 12 log is immutable and a
  memory is not: a person deletes it (Step 9) or the erasure does (Step 8).
  Storing the facts in the log would outlive both.
- **SUPERSEDE only what was shown.** A decision naming a memory not among that
  fact's neighbours adds the fact and retires nothing.
- **The decision call is skipped when nothing resembles.** Most runs of a young
  agent pay one call, not two.
- **Telephone numbers are read after dates are removed**, so an OUTCOME about
  what happened on a day is not dropped as naming somebody.
