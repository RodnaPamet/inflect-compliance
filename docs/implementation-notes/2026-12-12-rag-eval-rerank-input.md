# 2026-12-12 — The RAG eval can measure the reranked revision

**Commit:** see the pull request ("ci(rag-eval): a dispatch can measure the reranked revision").

## Design

`rag-eval.yml` gains one `workflow_dispatch` input, `rerank` (boolean, default
`false`). When it is ticked, a step after the embedder's starts `tei-rerank` on
`127.0.0.1:8081`, with the image, model, Hub revision and batch size the
canonical Compose file gives the service. Once `/health` answers, it writes
`AI_RERANK_LOCAL_BASE_URL` and `AI_RERANK_LOCAL_MODEL` to `GITHUB_ENV`.

Nothing else changes. The probe already asks `deploymentRerankModel()` for the
retrieval depth (50 with a reranker) and the answer stage already passes it to
the search, so the record is keyed by the reranked revision. That is the key
the mount gate compares once the operator sets the same two variables on the
VM.

## Decisions

- **A dispatch input, not a second schedule.** The Sunday record must stay on
  the revision production runs: a reranked record committed before the
  operator sets the variables would match nothing, and the newest record for
  the dense revision would stop arriving. The reranked record is a one-off,
  produced when the operator is ready, and committed with their change.
- **Pinned to the Compose file by the guardrail.** The image, the model, the
  revision and the batch size are compared with `tei-rerank`'s. The route
  variables come only from the step, never from the job env, so a scheduled
  run cannot rerank by accident.
- **The step fails the run if the reranker never answers.** A reranked
  dispatch that silently fell back to the dense order would write a record
  for the wrong revision.
