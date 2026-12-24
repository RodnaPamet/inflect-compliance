# 2026-12-24 — The ARES set to label, and the page it is labelled on

ARES Phase 0 (`docs/ai-architecture/ares.md`, D-EV-3: the operator labels, from
seed data only). This is everything of 0.2 and 0.3 that is not a person's
answer. **Nothing is labelled yet, so Phase 0 is not met.** No model was called
and nothing was spent: the triples come from two evaluation runs already on
`main`.

## Design

Two files under `evals/rag/labels/`, because one is built and the other is a
person's:

- `seed-triples.json` (and its `.sha256`) is what is labelled: the rubric and
  180 triples. A triple is a question of the evaluation set, one passage the
  product retrieved for it, and one statement of the answer the product gave.
- `seed-labels.json` will hold the raw answers (yes, no, can't tell; three per
  triple and round), the labeller by role, the day, and who accepted the
  rubric. It names the hash of the first file, so a label is always about the
  words that were read. It is absent until the operator has labelled.

`scripts/rag-eval/labels.ts` (pure) builds the first and checks the second:
counts and Cohen's kappa are recomputed from the raw answers every time and
stored nowhere. A set is refused while it is not one a judge may be trained on:
fewer than 150 yes-or-no answers to a question, fewer than 15 of the rarer
answer, an overlap not read twice, one person's second reading less than seven
days after the first, or labels about another version of the triples.

The operator labels on a private page (`scripts/rag-eval/label-page/`), built by
`label-set.ts --page` and published for the operator alone. It starts only once
the rules are accepted, saves each triple when its three questions are answered,
and brings the 30 overlap triples back a week after the last of them was read,
without showing the first answers. `label-set.ts --import` checks what the page
saved and writes the file; `--check` reports where the committed set stands.

## Files

| File | Role |
| --- | --- |
| `scripts/rag-eval/labels.ts` | the rubric, the build, the checks, kappa |
| `scripts/rag-eval/label-set.ts` | the command: write, page, import, check |
| `scripts/rag-eval/label-page/index.html` | the page |
| `evals/rag/labels/seed-triples.json` | the 180 triples |

## Decisions

- **One statement, not the whole answer.** The product's answers run to about a
  thousand characters, draw on up to ten passages and report on other tools ("I
  found no control for this"). Asked of a whole answer, "does this passage
  support it?" would be no for nearly every triple, and a judge trained on one
  answer learns nothing. Ragas scores faithfulness per statement for the same
  reason. A whole answer is later scored from its statements.
- **The draw is not the population.** Half the triples pair a passage with the
  statement that shares most words with it and half with one drawn by key.
  Without the first half there would be too few supported statements. So the
  share of yes answers here says nothing about how good the product is. Each
  triple records how it was paired and whether its passage holds the expected
  one, and Phase 2's intervals about the product must weigh both back. The page
  shows the labeller neither.
- **The incident management policy is left out.** The two pinned runs read it as
  a parsed PDF, and its chunks cannot be cut again without the parser. The other
  two policies are cut by the product's own sanitiser and chunker, and all 30
  passages used were compared, byte for byte, with what the product's index job
  stored in a scratch database.
- **The records are pinned** (`c194aa61b5bcc110` with the reranker,
  `efd7c2a61dac7f27` without). A later record, a larger evaluation set or a
  reworded seed policy does not move triples somebody has labelled; the build
  then says the set can no longer be rebuilt from the tree, which is not an
  error, and `--write` refuses once labels exist.
- **180 rather than 150**, so that up to 30 "can't tell" answers to a question
  leave the floor standing.
- **Agreement with one labeller is intra-rater**, the weaker of the two claims
  0.3 allows. The report says which it was (`one-labeller-twice` or
  `two-labellers`), and a second person may read the overlap instead, with no
  wait.
- **The rubric is not accepted by shipping it.** Accepting it is the operator's
  first act on the page, and the day is stored with the labels. The note that
  ships the labels names who accepted it.
- **The labels file names a role, never a person.** The repository is public.
- **All 52 questions are English**, so these judges are calibrated on English
  only. Bulgarian answers need labels of their own before ARES scores them.
