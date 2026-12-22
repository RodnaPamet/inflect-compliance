# 2026-12-21 — Ragas Phase 3: a distractor pass, an issue per new revision, and the figures in the product

**Commits:** `feat(evals): distractor pass and one run per new revision (Ragas 3.1, 3.2)`,
`feat(evals): Ragas figures over time on the agent reports page (Ragas 3.3)`,
`feat(evals): a new revision opens an issue instead of starting a paid run (Ragas 3.2)`

## Design

**The distractor pass (3.1).** Five documents in
`evals/rag/distractors/seed-policies.json`, each a near miss for one task
question. `corpus.ts` indexes them in a third answer tenant, beside the same
three seed policies. After the main judge has written its record, the judge
step asks the five questions again in that tenant through the same product
path, scores each answer with Ragas's `NoiseSensitivity(mode="irrelevant")`,
and writes a copy of the record with one more member:

```
distractorPass: { distractorsHash, mode: 'irrelevant', status, asked[],
                  cases[{ caseId, answer, retrieved[], noiseSensitivity | null, judgeOutputs[] }] }
```

`checkRagEvaluationRecord` recomputes the pass's figures (mean, scored, how
many answers had a distractor among their passages). The copy replaces the
record only when the pass and the TypeScript check both accept it.

**A new revision asks for a measurement (3.2).**

```
push to main touching a term of the key
  → rag-eval-on-revision.yml (no model key)
      → rerun.ts --key            this tree's evaluation key
      → past runs, by run title and by artifact name
      → rerun.ts --runs           CURRENT | ALREADY_RUN | DAY_SPENT | STALE
  STALE → one issue a key, with the command that starts rag-eval.yml
      → a person starts the run, titled with the key, or closes the issue
```

The evaluation key is a hash of the retriever revision, the set's hash and the
text of the seed policies the set names. A record states its corpus
(`corpusHash`) from this change on; a record that does not is read as being
about the corpus every earlier record was measured over, whose hash is a
constant in `rerun.ts`.

**The figures in the product (3.3).** An Evaluations tab on `/agents/reports`.

```
evals/rag/{records,sets}  (already in the runtime image, for the mount gate)
  → rag-history.ts               recompute, the gate's floors, which runs compare
  → rag-evaluation-history.ts    who may read; the view kept for the process's life
  → page.tsx                     offers the tab, reads only when it is asked for
  → EvaluationsTab               a list of values; a line only if the server sent one
```

The server decides whether there is a trend, not the component: `trend` is
`null` below three comparable runs, so no caller can draw a line the data does
not carry.

## Files

| File | Role |
| --- | --- |
| `evals/rag/distractors/seed-policies.json` | the five documents, seed text only |
| `src/lib/ai/evals/rag-distractors.ts` | their strict schema, hash, and the cases they ask |
| `src/lib/ai/evals/rag-record.ts` | optional `distractorPass` and `corpusHash`; the recompute |
| `evals/rag/inflect_rag/noise.py` | the judge half of the pass |
| `scripts/rag-eval/{corpus,answer,check}.ts` | the third tenant, `--pass distractors`, the accepted copy |
| `scripts/rag-eval/rerun.ts` | the evaluation key and the decision |
| `.github/workflows/rag-eval.yml` | runs the pass, takes the key a person answers, names its artifact by the key |
| `.github/workflows/rag-eval-on-revision.yml` | decides on a push, opens at most one issue a key |
| `src/lib/ai/evals/rag-history.ts` | the committed records as figures over time |
| `src/lib/ai/evals/rag-history-view.ts` | what reaches the browser, types only |
| `src/lib/evals/eval-operator-workspace.ts` | is this workspace the operator's |
| `src/app-layer/usecases/rag-evaluation-history.ts` | the gate and the read |
| `src/app/t/[tenantSlug]/(app)/agents/reports/evaluations/EvaluationsTab.tsx` | the tab |

## Decisions

- **The distractors are a pass of their own, not more of the measured
  corpus.** In the answer tenant they would change what context precision and
  every other floored figure is about: both committed records would be stale,
  `search_knowledge` would stay offered on figures about another corpus, and a
  paid run would be needed before anything could be compared again. In a
  separate tenant nothing that exists changes meaning.
- **The new members are optional, not a new record version.** The mount gate
  schema-checks every committed record before it orders them, so a version the
  old records do not carry would close the gate. Absent means "not measured",
  and every reader says so.
- **No floor for noise sensitivity.** D-EV-12 set the other floors from three
  measured records. Nothing has measured this one. It is a lower-is-better
  figure, and Ragas's own calibration does not put a good answer at zero, so a
  guessed ceiling would be a guess about the judge.
- **A failed pass fails the run and never the record.** The main record is
  uploaded and held to its floors first; the run then goes red. Swallowing the
  failure would read as "not measured" for ever.
- **The mount gate does not read the corpus hash.** A reworded seed policy
  does not make the retriever worse. The issue asks for the new text to be
  measured; it does not withdraw the tool.
- **The push asks; a person spends.** The first version of 3.2 started the run
  itself, once a key, behind the product's switch. A run costs about USD 4.70,
  and one started by a push is recurring spend nobody approved, so the workflow
  opens an issue with the exact command instead and holds no permission to
  dispatch. Starting the run from the push again is a small change if the owner
  asks for it.
- **A past run counts by its title OR by its artifact name.** The weekly run's
  title carries no key, so with titles alone a key the weekly run had already
  measured, whose record nobody had committed yet, would be asked for again by
  the next push.
- **One issue per key, open or closed.** Closing it is an answer, so the next
  push does not ask again. The weekly run still measures the key.
- **What is left.** GitHub's `paths` filter reads at most 300 changed files, so
  a push larger than that can miss the event; a dispatched run measures
  `main`'s head, which may be newer than the push that asked for it. Both are
  caught by the next weekly run.
- **The figures are the operator's to read, not every workspace's.** They
  measure the deployment. The page's own key is a workspace key every customer
  holds, so it cannot say who operates the platform; the list that already
  does, for switching these nightlies (`EVALS_SWITCH_ORG_SLUGS`), is asked
  beside it. The Evaluations card on the org settings page is wider (every
  organization's administrators unless opted out), but it shows a schedule and
  a switch, not a measurement. Narrow first: widening later takes nothing
  away.
- **Three comparable runs before a line.** Two points show a direction that
  nobody has measured. Runs compare only when the questions, the judge, the
  answer model, the corpus text and the probe corpus are the same; the
  retriever revision is the subject, so it may differ. Noise sensitivity also
  needs the same distractors.
- **The history is one point per revision, not per week.** A record is named by
  its retriever revision, which is how the mount gate finds it, and a newer one
  replaces it. A week-by-week line would need records kept under dated names;
  that is a change to what is committed, and is left to the owner.
- **Records are not held to today's prices here.** The gate also asks whether a
  record was priced under the current table and share. That decides whether it
  may vouch today, not what it measured, and a price change must not blank the
  history.
