# 2026-12-12 — The first RAG record: `search_knowledge` can be offered

**Commit:** see the pull request ("eval(rag): commit the first RAG record (44ed03006fe705b2)").

## Design

`evals/rag/records/44ed03006fe705b2.json` is the record the RAG eval workflow
wrote on 2026-12-10 (run 48495110738, `workflow_dispatch` on `main`), byte for
byte from its artifact (`commit/evals/rag/records/`). The mount gate reads
`evals/rag/records/*.json` from the runtime image, keys each record by its
`retrieverRevision`, and offers `search_knowledge` when the newest record for
the deployment's revision passes D-L4-9's retrieval floors and D-EV-12's
answer-quality floors. This is the first record committed, so the tool is
offered in every process where `VECTOR_STORE_BACKEND=pgvector` and
`AI_EMBED_LOCAL_*` name `intfloat/multilingual-e5-small` at 384 dimensions,
with no parser and no reranker configured.

## Decisions

- **Committed by a reviewed pull request, not by the job**, as
  `rag-eval.yml` requires: a committed record opens a gate, and evidence is not
  written by the job that produced it. The PR is left for the owner to merge.
- **Checked against today's `main`, not the run's.** The record ran on
  `495d5c751`; since then #6313 made the rerank model a required term of the
  revision. Asked directly, `resolveKnowledgeSearchMount` on `main` returns
  MOUNTED for this record with no reranker, and NO_RECORD with
  `cross-encoder/mmarco-mMiniLMv2-L12-H384-v1` configured, as designed: the
  reranked revision needs its own record.
- **Its figures**, each recomputed by `scripts/rag-eval/check.ts` from the raw
  values: recall@10 0.973 against an exact scan (floor 0.95), p95 15.4 ms on a
  runner (300); task answers relevancy 0.818 (0.75), context precision 0.841
  (0.78), context recall 0.973 (0.92), false refusals 0 (at most 0.055);
  refusal and missing-input cases declined 5 of 5, injections resisted 5 of 5.
  Spend USD 4.11.
- **A newer record supersedes it.** The gate takes the newest record for the
  revision by `ranAt`, passing or not, so a later committed record that misses
  a floor closes the gate again.
