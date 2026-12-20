# 2026-12-20 — Agent memory, Step 3: the write embeds its own text

## Design

```
writeExtractedMemories(ctx, { agentId, items: [{ text, category, … }] })
  ├─ parse (strict: an `embedding` or `embeddingRevision` member is a 400)
  ├─ the agent's own run? sanitise, digest
  ├─ embedMemoryPassages(ctx, distinct first spellings)   ← outside any transaction
  │     residency → getEmbeddingProvider → batches of 8 → checked answer
  │     → { vectors, revision = "<model>@<dims>", dims } | named refusal
  └─ transaction: dedupe, supersede, cap, insert (vector + revision per row), audit
```

`embedMemoryQuery` is the same call with input type `query`, for recall (Step 5).

## Files

| File | Role |
| --- | --- |
| `src/app-layer/services/agent-memory-embedding.ts` | The wrapper: residency route, batching, answer checks, refusals, metric |
| `src/lib/agentic/memory/embedding-revision.ts` | `<model>@<dims>`, or null when it cannot be stored |
| `src/app-layer/usecases/agent-memory.ts` | The write takes text only and embeds before its transaction |
| `src/lib/observability/integration-metrics.ts` | `agent_memory.embed` counter |

## Decisions

- **Text in, vector out of the seam.** Step 1 took the vector and revision from
  the caller, so whatever the extraction handed over would have been stored as
  if the seam made it. Now nothing but the deployment's route produces either.
- **Embed before the transaction**, each distinct fact once. Holding a database
  transaction across a TEI call would pin a connection for up to 15 s per batch.
  A fact that turns out to be a duplicate inside the transaction was embedded
  for nothing; at most 50 short texts, that is cheaper than a second read.
- **The first spelling is embedded**, because it is the one stored. The first
  draft used a `Map` built from the items, which keeps the last spelling; the
  unit test that pins the embedded texts caught it.
- **The revision names the model, not the provider**, by the rule in
  `src/lib/ai/embeddings/revision.ts`. Prefixes are not in it, matching the
  knowledge store's revision.
- **All or nothing.** A write never stores some of its facts, and a recall never
  ranks against part of an answer. A refusal is a 409 naming the reason.
