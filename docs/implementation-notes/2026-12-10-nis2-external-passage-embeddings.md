# 2026-12-10 — NIS2 external assessment, step 2a: passage embeddings

**Issue:** #6288 (step 2 of epic #6286), first of two pull requests.

## Design

The evaluation (step 2b) asks Claude about one NIS2 domain at a time. A
client's upload can hold thousands of passages, far more than one call can
read, so the job must choose which passages each call sees. The owner chose
embedding search on 2026-12-10.

```
extraction job: file READY ──► embedAssessmentPassages({ fileId })      best effort
evaluation:     catch-up   ──► embedAssessmentPassages({ assessmentId })
                retrieval  ──► nearestPassages(assessment, model, queries[], k)
```

- **Where the vector lives.** Two nullable columns on
  `Nis2ExternalAssessmentChunk`: `embedding` (pgvector `vector`) and
  `embeddingModel`. A CHECK keeps them NULL or set together. A passage is
  written once and never edited, so a vector can be out of date only by model,
  and every read filters on the configured model.
- **Where the text goes.** Only to the tenant's embedding route
  (`getEmbeddingProvider`), which is inside the deployment for every
  residency. When the route is refused, the pass reports `ROUTE_REFUSED` and
  writes nothing. It never writes a stub vector.
- **Retrieval** is one statement for every query: `unnest(queries) WITH
  ORDINALITY` with a `CROSS JOIN LATERAL` that takes the k nearest passages
  among the assessment's READY files. It is an exact scan (one assessment's
  rows), so it needs no index.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/nis2.prisma`, migration `20261210200000_nis2_external_passage_embeddings` | The two columns and their CHECKs |
| `src/app-layer/services/nis2-external-passages.ts` | Embed pass, count of passages still to embed, nearest-passage search |
| `src/app-layer/services/nis2-external-extract.ts` | Embeds a file right after it becomes READY; logs a failure and never throws |
| `src/lib/observability/integration-metrics.ts` | `nis2_external.embed` counter, by outcome and reason |

## Decisions

- **Columns on the passage row, not a sibling table like
  `KnowledgeChunkEmbedding`.** That table is keyed per model because the
  knowledge store re-cuts chunks and keeps vectors of several models while a
  rebuild runs. An assessment passage is immutable, and the evaluation reads
  only the configured model. A sibling table would need a join, a unique key
  and its own RLS, and it would buy nothing here.
- **Embedding at extraction time and again at evaluation time.** Embedding
  right after extraction spreads the cost, because the embedding service takes
  about 0.7 s per batch on the production VM. The evaluation's catch-up makes
  a failed or refused pass harmless, and it also covers a change of configured
  model.
- **A cursor on id while paging.** If a page's write is lost (for example, the
  file was removed during the pass), those rows are never read again, so the
  pass always ends.
- **Not in the evidence register or the knowledge store.** Owner decision 2 of
  the epic keeps the client's evidence inside the assessment. The assistant's
  knowledge search never sees these passages.
