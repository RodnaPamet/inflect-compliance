# 2026-12-20 — Agent memory, Step 1: the store

**Commit:** see the pull request that adds `prisma/migrations/20261220130000_agent_memory`.

## Design

The first step of `docs/agent-memory-design.md`: one table, `AgentMemory`, and
the code that owns it. mem0's algorithm comes later (Step 6); this step is the
place its facts are kept.

```
writeExtractedMemories (the agent's own run only)
    sanitise → keyed digest → dedupe (batch + current rows)
    → validate supersede targets (same agent, current)
    → live-set cap (500) → stamp superseded → insert → audit (ids, digests)
listAgentMemories      (inventory readers)
deleteAgentMemory / wipeAgentMemories (a person with admin.agent_registry)
            │
   AgentMemoryRepository   ← the one writer (guard)
            │
   AgentMemory  RLS + FORCE · append-only trigger · same-agent supersede trigger
                partial unique (tenantId, agentId, textDigest) WHERE live
```

## Files

| File | Role |
| --- | --- |
| `prisma/schema/agentic.prisma`, `auth.prisma` | the model and its two back-relations |
| `prisma/migrations/20261220130000_agent_memory/migration.sql` | table, CHECKs, two triggers, grants, RLS |
| `src/app-layer/repositories/AgentMemoryRepository.ts` | the one writer; live reads in one helper |
| `src/app-layer/usecases/agent-memory.ts` | the four verbs and who may use each |
| `src/lib/agentic/memory/categories.ts` | the closed category and verdict lists |
| `src/lib/agentic/memory/similarity.ts` | encode, decode and rank vectors in process |
| `src/lib/security/encrypted-fields.ts` | `memoryText`, `memoryEmbedding` |
| `eslint-rules/rules/require-agent-attribution.js` | `agentMemory` joins the attributed models |
| `tests/guards/agent-memory-single-write-seam.test.ts` | holds the one writer |
| `docs/agent-memory-design.md` | the design, corrected against main 3.596.0 |

## Decisions

- **Its own table, not the knowledge store.** `VectorRepository` filters a
  search by source model only, so a per-agent recall would be a tenant-wide
  top-k filtered afterwards, and `KnowledgeChunk` is the only home of chunk
  text by decision D-L4-2. One agent's memory is at most 500 rows, so an
  in-process cosine over decrypted vectors costs nothing that matters.
- **The vector is encrypted.** The knowledge store keeps vectors plaintext
  because an ANN index needs them; memory has no index, so it can encrypt.
- **No mem0 code is vendored.** Its `VectorStore` interface carries telemetry
  methods and an `update` an append-only store must refuse; mem0
  compatibility lives in the extraction algorithm.
- **Plain ids for the run and the person.** A composite FK with a
  column-scoped `SET NULL` would add schema-drift residue, and a run is
  deleted only with its agent or tenant, which cascade the memories first.
- **`UPDATE` is granted to `app_user`.** The supersede stamp is an UPDATE; the
  trigger confines every UPDATE to that stamp and the key-rotation re-wrap.
- **A duplicate never retires another memory.** An item whose fact is already
  live writes nothing, even when it names a memory to supersede.
- **A full memory refuses the whole write**, rather than dropping part of a
  run's facts silently.
- **Only the agent's own run writes.** `ctx.agentId` must be the agent; no
  person writes a memory, and no agent writes another's.
