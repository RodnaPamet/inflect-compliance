# 2026-12-24 — Controls and saved questionnaire answers in the knowledge index

## Design

The knowledge index held two sources: approved policy versions and evidence
files. Vector store step 2.5 names two more, controls and the questionnaire
answer library. This adds both to the index and leaves both out of search.

```
write (control saved, answer accepted, template installed)
   └─ commit ─▶ knowledge-index job ─▶ read the row again ─▶ chunk, embed, store
                                        └─ no longer indexable ─▶ remove its chunks

search_knowledge ─▶ mounted record ─▶ measuredSources ∩ what the caller may read
                                        └─ today: policies and evidence files
```

A **control** is indexed as its heading and four description fields, each
labelled, one paragraph each. It is indexable while it is the workspace's own,
not deleted and applicable. A **saved answer** is indexed with its question,
because the answer alone often reads "Yes, annually". Only the newest answer to
a question is indexed.

**A source is searched only once it has been measured.** The gate on
`search_knowledge` opens on a committed evaluation record. That record now
says which sources its corpus held (`corpusSources`), and the gate opens for a
source only when the record's corpus held it AND its set asks about it. The
committed record names no `corpusSources`, so it is read as covering the two
sources that existed when it was made. Production's search is therefore
unchanged by this.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/services/knowledge-sources.ts` | the two readers and their citations |
| `src/app-layer/jobs/knowledge-index-enqueue.ts` | the two enqueue helpers |
| `src/app-layer/usecases/control/mutations.ts`, `control/mappings.ts`, `framework/install.ts`, `questionnaire.ts` | queue the row after the write commits |
| `src/app-layer/services/knowledge-purge.ts` | a purged control takes its chunks with it |
| `src/app-layer/services/knowledge-search-mount.ts` | `measuredSources`, `searchableSources` |
| `src/app-layer/usecases/knowledge-search.ts` | searches what was measured and may be read |
| `src/lib/mcp/tools/knowledge-tools.ts` | the row rule: `controls.view` for both |
| `src/app-layer/services/knowledge-backfill.ts`, `scripts/knowledge-backfill.ts` | offer the rows stored before this |
| `src/lib/ai/evals/rag-record.ts`, `scripts/rag-eval/probe.ts`, `evals/rag/inflect_rag/record.py` | the record states `corpusSources` |

## Decisions

- **The source list is not part of the retriever revision.** The revision keys
  what a stored vector and a query depend on. A new source changes neither, and
  putting it in the key would close the gate on policies until a new paid run,
  though nothing about finding a policy had changed.
- **The status is in the citation, not in the text.** A passage saying
  "implemented" would go on saying it until the control was indexed again, and
  a status write would have to queue that. The citation is read when the
  passage is returned, so it is current.
- **A not-applicable or deleted control leaves the index.** A passage from one
  would answer "what do we do about X" with something the workspace does not
  do. Restoring it or marking it applicable queues it again.
- **A replaced answer is removed rather than kept as history.** Two answers to
  one question would be found together, and the older one reads as current.
  Accepting an answer queues the new row and the one it replaced. Two people
  accepting the same question at once can leave the older one's chunks behind;
  it is still never cited, because the citation asks again which is newest.
- **Both sources are read under `controls.view`**, the key their pages take.
- **The evaluation's own search reads every source.** Measuring a source that
  nobody may search yet is what it is for. Its scoped decision cannot be opened
  from `src/`, and a production process refuses it.
- **The backfill's cap counts missing rows, not rows read.** It read the first
  500 ids of a source and then dropped the indexed ones, so once those 500 were
  indexed it reported nothing to do whatever lay beyond them. Two hundred
  policies would never have shown it; a workspace with several frameworks
  installed has more than 500 controls. It now reads up to 20,000 ids and
  offers the first 500 with no chunk.

## What is left

The evaluation set asks about policies alone. Ragas 0.5 adds control and
questionnaire cases, with a corpus that holds both, and the record of that run
is what opens search to them.
