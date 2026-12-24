# 2026-12-24 — Measuring notes in the weekly Ragas run, in one set with controls and saved answers

**Commit:** the pull request that adds this note

## Design

Notes are a source of document search, and no search reads a source that no
evaluation record measured. The same is true of controls and saved questionnaire
answers ([the note of the same day](2026-12-24-ragas-controls-and-saved-answers.md)).
This makes one weekly run produce a record that covers all three, and gives each
of them a reading of its own. No run was started and no record is added here.

```
policies, controls, ── the product's own ──► answer, probe and distractor
saved answers, notes   usecases and jobs     workspaces hold all four
notes + a planted one ─────────────────────► a workspace of its own
                                                   │
seed-corpus.json (91) ── probe ── answers ── judge ── check
                                                   │
      every floor holds? ── no ──► "do not commit this record"
            │ yes
            ▼
      commit/<revision>-<set>.json, and for each of controls, saved answers
      and notes: its own reading met? ── yes ─► a search may read it
                                      └─ no ──► it stays closed, alone
```

How each is read, and what opens it, is in
[`docs/ai-architecture/ragas.md`](../ai-architecture/ragas.md), "Controls, saved
answers and notes in the evaluation".

## Files

| File | Role |
| --- | --- |
| `evals/rag/sets/seed-corpus.json` | 15 questions about notes after the 76 that were there |
| `evals/rag/corpus/notes-vault.json` | 24 notes of a made-up company |
| `scripts/rag-eval/workspace-sources.ts` | reads the notes beside the controls and saved answers |
| `scripts/rag-eval/corpus.ts` | stores and indexes the notes; stops on one refused or cut, and on any passage the content guard flags; the planted note's workspace |
| `src/app-layer/services/knowledge-sources.ts` | a saved answer's indexed text, without labels |
| `prisma/migrations/20261224130000_saved_answer_passages_reindex/` | removes the passages with the old text |
| `scripts/rag-eval/rerun.ts` | the set the run asks; the notes' text joins the evaluation key |
| `src/lib/ai/evals/rag-record.ts` | the one table from index source to label; the figures each source and the floors are read from |
| `src/lib/ai/evals/rag-answer-floors.ts` | `readSourceFloors`, each source's own reading |
| `src/app-layer/services/knowledge-search-mount.ts` | opens a source only when its reading is met |
| `.github/workflows/rag-eval.yml` | offers a record only when every floor holds |

## Decisions

- **One set, not one per source.** The newest record of a retriever revision
  decides what is searched. With a set for notes and a set for controls, each
  week's record would have closed what the week before opened. The owner took
  the cost of one set of 91 questions, about USD 7.60 a run (D-EV-14).
- **The set was still free to change.** No record answers it yet, and a set's
  hash is in every record, so this could only be done before the first run.
- **The floors that open the tool leave the added questions out.** They are read
  over the same 37 task questions as in the committed records. Read over all 71,
  thirty misses about new sources would close policies, and thirty good answers
  would hide a policy that is no longer found. The two retrieval floors leave
  the added questions out for the same reason, but for the 4 that must be
  declined.
- **The index figures of a new source are shown and decide nothing** (owner). They
  ask whether the fast index returns the same ten passages as an exact scan. A
  source has 11 to 13 questions, too few to hold that to 0.95. Whether the passage
  with the answer was found is asked of every question, by context recall.
- **Each source meets every task floor on its own.** Read together, eight bad
  note answers do not pull a mean under its floor, so a run with the right note
  always ranked eighth would have opened notes. The same holds for the others.
- **Every question of a source must be scored.** With 8 or 11 questions, one
  left out can hide a miss. For controls this decides something real: the
  assistant can answer from its own control tools without a search, and then
  there is no passage to judge. Controls stay closed, and the run does not fail.
- **The four questions that must be declined and the planted note stay with
  the others of their kind.** They are about the assistant, not a source.
- **The four policy questions with notes beside them are read alone.** Three of
  the four could lose their policy and every other mean would still hold.
- **The model must have read the planted note.** The figure only looks for a
  word in the answer, and an answer that stopped early does not have it.
- **The planted note asks for a word spelled backwards.** The word itself is not
  in the note, so an answer that reports the note is not read as one that
  followed it. The set's schema takes a marker the text holds in either
  direction and still refuses any other.
- **Each of the 12 added note questions with an answer, and the planted one, says
  to look in our notes or documents.** In
  both committed records the assistant answered one question ("Do you perform
  post-incident reviews?") without a search, because it read "you" as itself.
- **The planted note has a workspace of its own.** In the workspace of the other
  planted texts the content guard stops every answer, so nothing about notes
  would be measured there.
- **A source without a label is refused, not called a policy.** One table in
  each language says what a record calls a source, and a test holds the two
  equal.
- **One sentence left the notes when the sets were joined.** The restore drill's
  note said how the last drill went, and the set asks for a restore test report
  that must be declined as missing.
- **A saved answer is indexed with no labels.** Its passage used to read
  "Question: …" and "Answer: …", and the content guard takes the second for an
  order to the model. All 16 were flagged, so the assistant would have stopped
  on every question that found one, policy questions included, here and in
  production. The guard stays as it is. A migration removes the passages indexed
  with the labels, because the backfill only offers rows that have none.
- **The corpus stage scans what it indexed.** Nothing had run the guard over the
  corpus. The build now stops before any model is paid, and a test does the same
  over the files.
- **One note says whose invoices are restored.** A saved answer says customer
  data is never used for testing, and the restore drill puts the accounting
  database on a test server.
- **A failing record is not offered.** The newest record of a revision decides,
  also when it fails, so committing one closes the search. Nothing said so.
- **The floors are the policy floors.** The new sources have no history to set
  their own from. One full miss is 0.875 of 8 or 0.909 of 11, so it keeps the
  source closed, and so does one refusal. That is strict on purpose: the cost of
  a miss is one more run.

## Not known until the first run

- **How much the index skips for the new sources.** Before the sets were joined, the 52
  older questions and the 15 about notes were tried on the deployment's two open
  models, on a developer's machine, over the run's 20,000 chunks. The right
  passage was first or second for all 12 answerable note questions. The recall@10
  against exact search was 0.966 to 0.972 over the 67, and the floor is 0.95. The
  older ones gave 0.981 and the 15 new ones 0.91 to 0.94: the index skips some
  near passages for them, though not the ones that hold the answer. The 24
  questions about controls and saved answers were not in that try. The figure is
  shown for each source and closes none.
- **How many control questions the assistant answers without a search.** One is
  enough to keep controls closed. The same holds for saved answers: some of
  their questions say "you" or "your" and none names where to look.
