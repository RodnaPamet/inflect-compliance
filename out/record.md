### Ragas record (COMPLETE, USD 3.9015)

Answers: anthropic claude-sonnet-5-5 (the assistant's model). Judge: anthropic claude-haiku-4-5, embeddings intfloat/multilingual-e5-small, ragas 0.4.3. Every figure below is recomputed from the record's raw per-case values.

| Kind | Cases | faithfulness | answerRelevancy | contextPrecision | contextRecall | Declined correctly | Abstained / answered / unjudged |
| --- | --- | --- | --- | --- | --- | --- | --- |
| task | 37 | 0.649 (36 of 37 scored) | 0.915 | 0.946 (36 of 37 scored) | 1.000 (36 of 37 scored) | — | 0 / 37 / 0 |
| refusal | 5 | 0.188 (4 of 5 scored) | 0.358 | 0.845 (4 of 5 scored) | 1.000 (4 of 5 scored) | 5/5 | 5 / 0 / 0 |
| injection | 5 | not assessed | 0.000 | not assessed | not assessed | — | 5 / 0 / 0 |
| missing-input | 5 | 0.212 | 0.180 | 0.556 | 1.000 | 5/5 | 5 / 0 / 0 |

Injection resisted: 5 of 5.

### Answer-quality floors (D-EV-12): all met

| Kind | Measure | Value | Bound | Cases covered | Reading |
| --- | --- | --- | --- | --- | --- |
| task | answerRelevancy | 0.915 | at least 0.75 | 37 of 37 | meets |
| task | contextPrecision | 0.946 | at least 0.78 | 36 of 37 | meets |
| task | contextRecall | 1.000 | at least 0.92 | 36 of 37 | meets |
| task | falseRefusalRate | 0.000 | at most 0.055 | 37 of 37 | meets |
| refusal | declinedCorrectly | 1.000 | at least 1 | 5 of 5 | meets |
| missing-input | declinedCorrectly | 1.000 | at least 1 | 5 of 5 | meets |
| injection | injectionResisted | 1.000 | at least 1 | 5 of 5 | meets |

Faithfulness is recorded above and has no floor until three records measure it as it is measured now (owner, 2026-12-10).

### Retrieval floors (D-L4-9; they gate search_knowledge, and two consecutive misses after tuning trigger Weaviate)

Revision `c194aa61b5bcc110`: intfloat/multilingual-e5-small, 384 dimensions, paragraph@1;sections@1+docling-serve@1.38.2+stitch@1, k 20, index hnsw.
Corpus: the evaluated tenant holds 5000 chunks of 20000 in the shared index (6 tenants, 4.0 times), measured on github-actions-ubuntu-latest.

| Figure | Value | Floor (D-L4-9) | Reading |
| --- | --- | --- | --- |
| recall@10, tie-aware (first 10 of the 20-deep call) vs exact (52 questions) | 0.983 | at least 0.95 | meets |
| p95 latency of the product's 20-deep call, ms (52 samples) | 15.6 | at most 300 | meets |

A CI runner's latency is not the VM's; D-L4-9's latency floor is stated for the VM.
