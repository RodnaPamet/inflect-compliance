# 2026-12-24: The weekly evaluation asks about controls and saved answers (Ragas 0.5)

**Commit:** `<sha> feat(evals): ask the weekly search evaluation about controls and saved answers`

## Design

Controls and saved questionnaire answers are indexed (weaviate.md 2.5) and not
searched: `search_knowledge` reads a source only when the evaluation record that
opened its gate names it in `corpusSources`. This change is the question set
that can produce such a record.

```
evals/rag/sets/seed-corpus.json      76 cases: the 52 policy cases, unchanged,
                                     and 24 over controls and saved answers
evals/rag/corpus/seed-corpus.json    the texts they rest on: 20 seeded control
                                     codes, 16 question-and-answer pairs
        |
scripts/rag-eval/corpus.ts           installs the controls and imports a
        |                            questionnaire whose answers a person
        |                            accepts, then runs the knowledge-index job
probe.ts -> answer.ts -> the judge -> record.json (corpusSources, corpusHash)
```

Every tenant that asks (probe, answers, distractors) gets the two sources
through the product's own usecases, so a chunk's text is what production would
index. The build refuses to go on when a passage a question rests on is not in
the indexed text.

The seed corpus hash now covers the listed controls' text and the saved answers
as well as the policies, and the hash of a set that names neither is unchanged.
The new set is therefore a new evaluation key: the workflow that watches `main`
opens one "measurement due" issue and starts nothing (D-EV-13).

## Files

| File | Role |
| --- | --- |
| `evals/rag/sets/seed-corpus.json` | the weekly run's set, with its content hash beside it |
| `evals/rag/corpus/seed-corpus.json` | the controls and saved answers the corpus is built from |
| `scripts/rag-eval/workspace-sources.ts` | reads that file, and refuses one that does not match the set |
| `scripts/rag-eval/corpus.ts` | puts both sources in every tenant that asks |
| `scripts/rag-eval/rerun.ts` | the corpus hash, and when a measurement is due |
| `src/lib/ai/evals/rag-record.ts` | `ragRecordFileName` |
| `.github/workflows/rag-eval.yml` | asks the new set |

## Decisions

- **A second set, not an edit of the first.** The two committed records answer
  `seed-policies.json`, and the gate checks a record against the set it names.
  Editing the set would close `search_knowledge` in production until the next
  passing run. The new set carries the old cases word for word, so a figure over
  the policy cases can still be compared between runs.
- **The retriever's 250 questions stay their own set.** They compare embedders
  and rerankers and are never answered or judged, so they cost nothing to ask.
  Judging 200 cases would cost about USD 15 a run, against a share of USD 10.00.
  Tests hold both sets to the seeded policies and keep any question out of both.
- **The answer library is a fixture of the evaluation, not of the demo seed.**
  Nobody but the evaluation reads it, and a row in the demo seed would appear in
  every demo workspace.
- **Neighbours nobody asks about.** 20 controls and 16 answers are indexed and
  fewer are asked about, so a question has to find its source among similar ones.
- **A record's file is named by revision and set.** By the revision alone, the
  first record of the new set would have replaced the file the ARES triples
  quote from. The gate has never read the name.
- **The run costs about USD 2 more** (D-EV-14, owner, 2026-12-24): about USD 6.50
  a Sunday with the distractor pass, inside the unchanged USD 10.00 share.
- **No floor moves.** If the new cases score under a floor, the record fails and
  the two sources stay closed, which is what the gate is for.

## Not known until the first run

The assistant is also offered tools that list and search controls. A control
question it answers through those, without `search_knowledge`, leaves no passage
to judge and is counted as not scored. A run fails when fewer than 95% of the
task answers are scored, so about two such answers are tolerated. No model key
is available where this was built, so this was not measured.

**Changed later the same day:** 15 questions about notes joined this set, and a
control question answered without a search now keeps only controls closed. See
[Measuring notes in the weekly run](2026-12-24-notes-vault-measurement.md).
