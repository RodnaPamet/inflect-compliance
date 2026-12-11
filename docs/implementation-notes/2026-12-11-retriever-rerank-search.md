# 2026-12-11 — The search reranks, and the reranker is measured

Retriever Phase 2.2–2.3 (`docs/ai-architecture/nemotron-retriever.md`). The
owner chose on 2026-12-11 to build the code, measure the reranker on a CI
runner, and decide the deployment with the number.

## Design

```
question ─ embed ─ store: depth = knowledgeRetrievalDepth(rerankModel)
                          (20 without a reranker, 50 with one)
         ─ hydrate the WHOLE result under RLS (chunk text, hash check, citation)
         ─ no reranker: first k, as before
         ─ reranker:    cross-encoder over the survivors, in dense order,
                        ranked down to the revision's k (20); caller keeps k
                        any failure → dense order, rerank.applied: false + reason
```

The rerank model is a term of the REVISION, not a search flag.
`knowledgeRetrieverRevision(route, parserRevision, rerankModel)` takes it as
a required argument, and every production caller passes
`deploymentRerankModel()` (the rerank route's model, `null` while
`AI_RERANK_LOCAL_*` is unset): the mount gate, `searchKnowledge` (through
`mount.revision`), the Ragas probe and the answer stage. Configuring a
reranker is therefore a new revision, and the gate refuses until a record
measured with it lands.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/services/knowledge-search-revision.ts` | `rerankModel` argument, `KNOWLEDGE_RERANK_POOL`, `knowledgeRetrievalDepth`; `efSearch` follows the depth |
| `src/lib/ai/embeddings/select.ts` | `deploymentRerankModel()` |
| `src/app-layer/services/knowledge-search-mount.ts` | keys the gate by the deployment's rerank model (test seam `rerankModel`) |
| `src/app-layer/usecases/knowledge-search.ts` | pool depth, hydrate-then-rerank, `rerank` outcome on the result |
| `scripts/rag-eval/search-seam.ts`, `probe.ts`, `answer.ts` | the probe asks the store at the same depth and keys its record by the same revision |
| `tests/unit/knowledge-search-rerank.test.ts` | order, hydration before rerank, the three fallbacks, the unchanged path |
| `tests/integration/knowledge-search-tool.test.ts` | a chunk of tenant B named to tenant A's search never reaches the cross-encoder |
| `tests/unit/rag-eval-gate-agreement.test.ts` | the harness and the gate agree on a reranked revision; a record without the reranker does not open a gate with one |

## Decisions

- **The probe still measures the dense stage.** D-L4-9's recall@10 floor is a
  statement about the index (ANN against exact), so the probe reads its first
  10 from the dense call at the pool's depth. The rerank's effect reaches the
  record through the answer stage, which asks `search_knowledge` itself.
- **A route that serves another model keeps the dense order.** The record was
  measured with the model the revision names; another model's order must not
  stand in for it. The provider's `/info` check catches the same at the wire.
- **The result says when it was not reranked**, and carries no `rerank`
  member when the revision has no reranker, so the unconfigured path is
  byte-for-byte what it was.
- **The pool stays 50**, the seam's bound and the benchmark's `RERANK_DEPTH`.
  The measurement below says one CPU core cannot rerank 50 passages inside
  the 15 s deadline, so the pool size is part of the owner's decision, not
  this change's.

## The measurement

A temporary workflow on an orphan branch, never merged
(`claude/tei-rerank-facts-tmp`, run 48803054932), ran `BAAI/bge-reranker-base`
at `2cfc18c9` on `tei-embed`'s patched image with its exact flags at 1.0 CPU,
under 2, 3 and 6 GB, then 30 requests of 50 passages and 50 of 10, each
passage 1,200 characters:

| Limit | Outcome | `memory.peak` (MiB) | 50 passages p50 | 10 passages p50 |
| --- | --- | ---: | ---: | ---: |
| 2 GB | OOM-killed while loading | — | — | — |
| 3 GB | held, page cache reclaimed (anon 1,712) | 3,072 | 20.3 s | 4.1 s |
| 6 GB | held (anon 1,710, file 1,077) | 3,218 | 23.6 s | 4.7 s |

Twice the capacity budget's estimate, and about 2.2 passages a second. The
master roadmap's capacity budget and the retriever's 2.4 carry the figures.
