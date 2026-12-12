# 2026-12-12 — `search_knowledge` stops sending the reranker's name

## Design

`searchKnowledge` reports, with a reranker configured, whether the hits are in
the cross-encoder's order: `rerank: { model, applied, reason? }`. The
`search_knowledge` tool handed that object to the model unchanged. Every read
result is egress-scanned on its way to the model provider (`runGuardedTool`),
and the deployment's reranker, `cross-encoder/mmarco-mMiniLMv2-L12-H384-v1`,
matches `egr.high_entropy_secret.token`. Under the default `balanced` mode a
suspicious egress verdict flags, so every search tripped the run's review
latch and the assistant stopped with "the content guard flagged something in
what I read" before any passage reached it.

The RAG eval dispatched with `rerank` ticked (run 48953157681) is what showed
it: retrieval met its floors (recall@10 0.983, p95 15.3 ms) and every one of
the 52 answers saw zero passages (false refusals 0.973). Production never ran
it, because the reranker is not configured there yet; it would have broken
search the moment the operator's `AI_RERANK_LOCAL_*` landed.

`modelFacingSearchResult` in `src/lib/mcp/tools/knowledge-tools.ts` now drops
`model` from the rerank outcome on the way out of the tool. The usecase's
result is unchanged; only what the model is handed is narrowed.

## Files

| File | Role |
| --- | --- |
| `src/lib/mcp/tools/knowledge-tools.ts` | `modelFacingSearchResult`; the tool's `run` returns it |
| `tests/unit/knowledge-search-tool.test.ts` | Section 5: the real guard passes a reranked result, applied and not, and the name is not sent; the name alone still trips the rule |
| `docs/ai-architecture/nemotron-retriever.md` | Phase 2.4: what the first reranked dispatch found |

## Decisions

- **The guard is not loosened.** An allowlist for model names would be an
  exemption in the secret scanner keyed on text a configuration supplies. The
  model has no use for the name, so the fix is not to send it.
- **`applied` and `reason` stay.** They are what lets the model, and the eval,
  tell a cross-encoder order from the dense fallback, and the reasons are
  fixed codes; every one of them scans clean.
- **The embedding model name stays in the result.** `intfloat/multilingual-e5-small`
  scans clean, and the answer stage reads it. A future embedder whose name
  trips the rule would show up the same way, in the eval, before production.
