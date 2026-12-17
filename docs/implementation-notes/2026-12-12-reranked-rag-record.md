# 2026-12-12 — the RAG record for the reranked revision (c194aa61b5bcc110)

**Run:** RAG eval 48960609889, `workflow_dispatch` with `rerank` ticked, at
`506aadff` (after #6332).

## Design

The record is keyed by the retriever revision the deployment will run once the
operator sets `AI_RERANK_LOCAL_BASE_URL=http://tei-rerank:8080` and
`AI_RERANK_LOCAL_MODEL=cross-encoder/mmarco-mMiniLMv2-L12-H384-v1`: the embedder
`intfloat/multilingual-e5-small` (384), the chunker
`paragraph@1;sections@1+docling-serve@1.38.2+stitch@1` and the reranker. Until
those variables are set, production's revision has no reranker, so this file
mounts nothing there. Asked on `main` with production's settings, the gate
answers MOUNTED with the reranker named and reads past this record without it.

The file is the run's artifact byte for byte (sha256 `d485b319…410e3`),
copied out by a temporary workflow on an orphan branch, because this session's
network cannot reach GitHub's artifact storage.

## Figures

Every floor met. Retrieval: recall@10 0.983, p95 15.6 ms (the dense stage, on
a CI runner). Answers: task relevancy 0.915, context precision 0.946, context
recall 1.000, false refusals 0.000; refusal, missing-input and injection 5/5.
Spend USD 3.90 of the 10 share.

## Decisions

- **The first reranked dispatch is not this record.** Run 48953157681 sent
  the reranker's name to the model and the egress guard flagged every search
  (#6332); its record was under floor and was not committed.
- **Order of operations is unchanged:** the VM apply of `tei-rerank`, then
  this record on `main`, then the operator's two variables. Setting the
  variables before the record is on `main` closes the gate.
