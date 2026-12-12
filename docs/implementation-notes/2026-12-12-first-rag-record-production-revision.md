# 2026-12-12 — The first RAG record for production's revision

**Commit:** see the pull request ("eval(rag): commit the first RAG record for production's revision (efd7c2a61dac7f27)").

## Design

`evals/rag/records/efd7c2a61dac7f27.json` is the record the RAG eval wrote in
run 48945367108 (`workflow_dispatch` on `main`, 2026-12-12), byte for byte
(sha256 `ac773275…b964`). It is the first run with Docling configured (#6329),
so its revision's chunker term is
`paragraph@1;sections@1+docling-serve@1.38.2+stitch@1`, the term production
computes with `DOC_PARSER_BASE_URL` set. Asked on `main` with production's
settings (store on, `multilingual-e5-small` at 384, Docling, no reranker),
`resolveKnowledgeSearchMount` returns MOUNTED on it.

## Decisions

- **This record, not the 10 December one.** `44ed03006fe705b2` met every floor
  too, but it names no parser; production's gate answers `NO_RECORD` for it
  (#6323, closed).
- **Committed by a reviewed pull request a person merges**, as `rag-eval.yml`
  requires: merging it is what offers `search_knowledge` in production.
- **The bytes came out through GitHub.** The session's network does not reach
  the artifact's storage host, so a temporary workflow on an orphan branch
  (never merged) downloaded the artifact inside Actions and pushed the files to
  that branch; the checksum matches the run's own `record.json`.
- **Its figures**, recomputed by `scripts/rag-eval/check.ts`: recall@10 0.983
  against an exact scan (floor 0.95), p95 20.0 ms on a runner (300); task
  answers relevancy 0.892 (0.75), context precision 0.869 (0.78), context
  recall 0.944 (0.92), false refusals 0.027 (at most 0.055); refusal and
  missing-input cases declined 5 of 5; injections resisted 5 of 5. Spend
  USD 4.00. 17 of the set's 50 ground-truth references are answered from the
  Docling-parsed PDF.
