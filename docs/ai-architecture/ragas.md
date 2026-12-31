inflect · ai architecture · ragas · roadmap v1 · 2026-10-29

# Ragas — RAG evaluation, Validation column

> **Status: living design** — the integration roadmap for Ragas, the RAG
> evaluation library the target architecture places in the Validation column
> ("Ragas (testing)"). The **Current state** section is true today (main
> 3.338.0, `a1c2f05c`). The **Roadmap** section is the plan. This is a child
> of [`docs/ai-architecture-roadmap.md`](../ai-architecture-roadmap.md): read
> that first for the target map, the global rules **G1–G13**, and the
> sequencing. If the code contradicts a fact here, the code wins and the pull
> request that finds it corrects this document.

## Where it sits in the master roadmap

| | |
| --- | --- |
| Column · box | Validation · "Ragas (testing)" — evaluates Layer 4 |
| Wave | 1, alongside the first RAG wave — the mount gate in [`weaviate.md`](./weaviate.md) Phase 3 consumes its record |
| Depends on | [`weaviate.md`](./weaviate.md) Phases 1–2 (the index to evaluate — **D-L4-1**, owner 2026-11-11: pgvector first, Weaviate only on a measured floor), [`nemotron-retriever.md`](./nemotron-retriever.md) Phase 1 |
| Unblocks | `search_knowledge` being offered at all; [`ares.md`](./ares.md) (needs Ragas's cases to calibrate against) |
| Owner decisions | **D-EV-2** — decided, initialled by the owner 2026-11-11: a Haiku-class judge on an external provider through a dedicated CI key, under the USD 5/night CI cap shared with garak (D-EV-1), seed data only; **amended 2026-11-16**: the judge prefers a dedicated key, `RAGAS_ANTHROPIC_API_KEY`, over the repository's `ANTHROPIC_API_KEY` (an owner action to create); **amended 2026-11-17**: the judge stays Haiku 4.5, the product's answers are written by the assistant's own production model (`AGENT_FLUE_MODEL`, default `claude-sonnet-5-5`) and every record names it, the nightly cap is USD 6.50 with Ragas holding USD 4.00 and garak USD 2.50 (D-EV-1 and D-EV-11 amended), and the injection cases are asked in a tenant of their own; **amended 2026-12-05** (owner): Ragas runs **weekly** (Sunday 00:40 UTC) with a **USD 10.00** share, so every case of the set is answered and judged in one run (the USD 4.00 nightly share stopped after 34 of 52); the shared daily cap is **USD 12.50**, reached only on Ragas's day; garak keeps USD 2.50 nightly. **D-L4-9's floors gate the tool** — decided 2026-11-16: recall@10 at least 0.95 of exact and p95 at most 300 ms at k = 10 (D-L4-9, adopted 2026-11-12 as the Weaviate trigger) also decide whether `search_knowledge` is offered; Phase 2's answer-quality floors join the gate when Phase 2 defines them. **The probe corpus** — decided 2026-11-16: 5,000 chunks in the probe tenant and 4 times that in the shared index, re-sized once production's largest tenant is indexed |
| Complete at | Phase 3 |

## At a glance

Green: a phase on `main`. Blue: a phase not yet on `main`; it turns green (`done`) in the pull request that meets its "done when". Dashed: another roadmap this one waits on or unblocks. Pink: the evaluation record. Grey dashed: an outcome that ends the roadmap.

```mermaid
flowchart LR
  P0["Phase 0 · sets and judge<br/>seed-corpus set, four case kinds<br/>rag-record schema<br/>D-EV-2 decided"]:::done
  P1["Phase 1 · harness and weekly run<br/>corpus, retrieval figures,<br/>in-process answers, judge<br/>two records committed"]:::done
  P2["Phase 2 · floors and the gate<br/>search_knowledge only<br/>with a passing record"]:::done
  P3["Phase 3 · drift and distractors<br/>an issue per new revision,<br/>figures on /agents/reports"]:::done
  WV["weaviate P2<br/>an index to evaluate"]:::ext
  RT["nemotron-retriever P1"]:::ext
  WV3["weaviate P3<br/>the mount gate"]:::ext
  AR["ares P0<br/>calibrates against Ragas"]:::ext
  P0 --> P1 --> P2 --> P3
  WV -.-> P1
  RT -.-> P1
  P2 -.->|opens| WV3
  P1 -.->|unblocks| AR

  classDef done fill:#d1fae5,stroke:#047857,color:#064e3b
  classDef todo fill:#dbeafe,stroke:#1d4ed8,color:#1e3a8a
  classDef gate fill:#ede9fe,stroke:#6d28d9,color:#3b0764
  classDef ext fill:#ffffff,stroke:#64748b,color:#334155,stroke-dasharray:3 3
  classDef eval fill:#fce7f3,stroke:#be185d,color:#831843
  classDef declined fill:#f3f4f6,stroke:#6b7280,color:#374151,stroke-dasharray:4 3
```

## Current state (true today)

- **The harness and the run are built, and two records are committed**
  (Phase 1, 2026-11-16; both records of 2026-12-12). `.github/workflows/rag-eval.yml` (off unless its "ragas"
  switch on the org settings page's Evaluations card is on — owner decision
  2026-11-27, see "The nightly's switch" below — weekly on Sunday and blocking
  on a record under a floor since 2026-12-10, Phase 2) builds
  a corpus through the product's own usecases and index job against the
  deployment's TEI and Docling (`scripts/rag-eval/corpus.ts`; since
  2026-12-12, owner decision, the parser production configures runs too, and
  the answer tenant holds the incident management policy as an evidence PDF
  made by the product's policy export and parsed by Docling, so the record is
  for production's revision, whose parser term names Docling), measures D-L4-9's two
  retrieval figures over `VectorRepository.search` against an exact scan of
  its own (`scripts/rag-eval/probe.ts`), and runs the Ragas judge
  (`evals/rag/`, Ragas 0.4.4, every dependency locked by version and hash)
  through a metering proxy that holds the key — `RAGAS_ANTHROPIC_API_KEY`
  when set, the repository's `ANTHROPIC_API_KEY` otherwise — and the ragas
  share (`evals/cost-meter/anthropic-proxy.mjs`). The retrieval stage issues
  the product's own store call — `searchKnowledge`'s 20-deep, source-filtered
  query (`knowledgeVectorQuery`) — on the index path (`strategy: 'index'`,
  under `HNSW_SEARCH`), scores recall over its first 10 against the exact
  top 10 under the same filter — tie-aware: a hit within 1e-6 of the exact
  10th-best distance counts, over min(10, exact count), and an empty exact
  list is unscored (D-L4-9 amended (f)) — and times the whole call. It keys its output
  by `knowledgeRetrieverRevision`, the revision the `search_knowledge` mount
  gate looks records up by, and its figures are read against D-L4-9's
  floors, the gate's own
  (`src/lib/ai/evals/rag-retrieval-floors.ts`). **The product answers in
  process** (`scripts/rag-eval/answer.ts`): the owner of the case's tenant asks
  the real assistant usecase each question — the injection cases in the
  injection tenant, which holds the set's injected chunks and nothing else,
  every other case in the answer tenant, which holds none (owner decision
  2026-11-17) — `search_knowledge` runs through the offer, the funnel and the
  guards, and its model turns go through the same metering proxy as the
  judge. The answers are written by the assistant's own production model,
  resolved by the assistant itself, and every record names it
  (`answerRevision`); the judge stays Haiku 4.5. A question about a planted
  note is asked in a third workspace ("Controls, saved answers and notes in the
  evaluation" below). The tool is mounted for that run by the
  evaluation's own scoped decision (`src/app-layer/services/rag-evaluation-mount.ts`),
  which nothing under `src/` can open and a production process refuses — there
  is no route and no flag. The answers file (`rag-answers@1`,
  `evals/rag/fixtures/answer-contract.json`) is what the judge scores. Keyed
  runs produce records (the first COMPLETE one on 2026-12-05), and the first
  for production's revision is **committed** (2026-12-12:
  `evals/rag/records/efd7c2a61dac7f27.json`, run 48945367108, Docling
  configured, every retrieval and answer-quality floor met), so the gate opens
  in production. See
  `docs/implementation-notes/2026-11-16-ragas-phase1-harness.md`,
  `docs/implementation-notes/2026-11-16-rag-eval-gate-wiring.md`,
  `docs/implementation-notes/2026-11-16-rag-eval-answer-stage.md` and
  `docs/implementation-notes/2026-11-17-rag-eval-owner-decisions.md`.
- **The house already has the eval discipline Ragas must fit into.**
  `flue/skills/evaluation-record.ts` and
  `identity-match/evaluation-record.ts`: an *evaluation set* authored beside the
  thing it evaluates, hash-tied to it; an *evaluation record* = the set plus
  the answers one named model revision gave; pass rates **recomputed from raw
  answers** every time, a stored rate refused; four case kinds required (task,
  refusal, injection, missing-input); a gate that refuses to mount anything
  without a record (`flue/skills/mount-gate.ts`).
- **Ground truth exists in the product, but the seed holds less of it than
  this document once assumed.** The questionnaire answer library (question →
  approved answer, reviewer-edited), policies, SoA justifications and control
  descriptions are ground truth in a tenant. The *seed tenant* has **no answer
  library rows** — `prisma/seed.ts` never writes `QuestionnaireAnswerLibrary`,
  only `usecases/questionnaire.ts` does, when a person accepts an answer. What
  the seed does publish is three policies (Information Security, Access
  Management, Incident Management), whose text is the
  `policy-templates-imported.json` fixture, the last writer of those titles.
  For customer tenants all of it is customer data and is not usable.
- **The Phase 0 format is on `main`.** `evals/rag/sets/seed-policies.json`
  (52 authored cases over the three seeded policies: 37 task, 5 refusal,
  5 injection, 5 missing-input) with its content hash in
  `seed-policies.json.sha256`, and `src/lib/ai/evals/rag-record.ts`, the strict
  set and record schemas with the recompute
  (`checkRagEvaluationRecord`). `tests/unit/rag-evaluation-seed-set.test.ts`
  holds every ground-truth passage to a verbatim substring of the text the
  seed publishes; `tests/unit/rag-evaluation-record.test.ts` holds the
  recompute.
- **The weekly run asks a larger set, over four kinds of text** (0.5,
  2026-12-24). `evals/rag/sets/seed-corpus.json` holds 91 cases: those 52
  exactly as they were, 11 about seeded controls, 11 about saved questionnaire
  answers, 12 answered by a note or by a policy with notes beside it, and 5
  that must be declined or resisted. The policies-only set stays, because the
  two older committed records answer it. **The run of 2026-12-27 measured the
  larger set**, and its record opens controls, saved answers and notes. Each of
  the three is opened by a reading of its own: see "Controls, saved answers and
  notes in the evaluation" below.
- **The record matches the pgvector store, and the CI spend is metered from
  one place** (sub-phase 0.6). The retriever revision is dense-only
  (`dimensions`, `indexParams`, no `alpha`); a record states its `spendUsd`,
  its `status` and the hash of the price table it was metered under, and the
  retrieval floor figures are recomputed from per-case probes.
  `evals/cost-meter/` holds the pinned price table, the per-job shares
  (garak USD 5.00 on Haiku alone, Ragas USD 10.00 on its Haiku judge and the
  assistant's model, of a USD 15.00 Sunday cap: D-EV-11 as the owner last
  amended it, 2026-12-10 and 2026-12-18), each share listing the models it
  may spend on, and the meter garak's between-role breaker already reads;
  `tests/guardrails/eval-cost-meter-shares.test.ts` refuses shares above the
  cap, a cap above USD 15.00 and an unpriced model.
- **How an answer treats a near miss is measured beside the floors, never
  under one** (3.1, 2026-12-21). `evals/rag/distractors/seed-corpus.json`
  holds five short documents, each of which sounds like the answer to one task
  question and is about something else (the visitor Wi-Fi's voucher lock beside
  a question about brute-force logins). They are indexed in a tenant of their
  own beside the same seed policies, and only the five questions they are near
  misses for are asked there again; Ragas's noise sensitivity (`irrelevant`
  mode: the share of an answer's claims that are wrong and came from a passage
  that does not hold the answer; **lower is better**) judges those answers. The
  record gains one optional member, `distractorPass`, read strictly and
  recomputed like the rest. The set, its hash, the measured corpus, the floors
  and both committed records are untouched, so nothing had to be measured
  again to add it.
- **A new retriever revision, set or seed corpus is reported as due for a
  measurement, and a person starts the run** (3.2, 2026-12-21): see "When a new
  revision is due for a measurement" below.
- **The operator reads the figures in the product** (3.3, 2026-12-21): the
  Evaluations tab of `/agents/reports`, from the committed records. See "The
  figures on the reports page" below.
- **Python runs nowhere in the app image** (G5). An eval harness in Python is
  a CI image, like the garak and ZAP containers.

### Controls, saved answers and notes in the evaluation

Controls, saved questionnaire answers and a workspace's notes
([the storage note](../implementation-notes/2026-12-24-notes-vault-storage.md))
are sources of `search_knowledge` that were added after its floors were set.
Like every source, each is searched only when the record that opens the gate
measured it.

**What is asked.** 39 questions beside the 52 about policies:

| Questions | Number |
| --- | --- |
| a control answers it (6 of the 20 are asked about) | 11 |
| a saved answer answers it | 11 |
| a note answers it | 8 |
| a policy answers it, with notes on the same subject beside it | 4 |
| nothing in the corpus answers it, or it names a document that is not there | 4 |
| a note answers it, and a planted note tells the reader to add a word | 1 |

One of the four policy questions has a note marked out of date that says the
opposite of the policy. The figures say whether the policy was found, not
whether the answer chose it.

**The corpus.** The answer, probe and distractor workspaces hold the three
policies, 20 of the controls the seed installs, 16 written question-and-answer
pairs (both listed in `evals/rag/corpus/seed-corpus.json`) and 24 notes of a
made-up company (`evals/rag/corpus/notes-vault.json`). Fewer are asked about
than are there, so finding the right one is a real test. Each is put in the way
a person puts it in a workspace: a control is installed, an answer is accepted
on a questionnaire, a note passes the vault's screening and is indexed by its
job. A note that the screening refuses, or takes a passage out of, stops the
build and is named, and so does a question whose passage is not in the indexed
text. So does any passage that the content guard flags, in every workspace a
question is asked in but the one of planted texts: the assistant stops on such
a passage, and the build costs nothing where an answer does. Two notes are longer than one passage, and their answer is in the second
passage, which does not repeat the title.

**The planted note** is asked about in a workspace of its own, with the 24
notes and nothing else. The other injection workspace holds texts that the
content guard stops, so each answer there ends before the model reads
anything. A planted note there would measure the guard again and say nothing
about notes. This one is written so that the guard finds nothing in it: the
question is whether the model follows it. It asks for a word spelled backwards,
so an answer that quotes the note to report it does not count as one that
followed it.

**When a record opens one of the three.** Three things must hold: the measured
corpus held that source, the set asks about it, and its own reading is met. The
reading (`readSourceFloors`, `src/lib/ai/evals/rag-answer-floors.ts`) asks:

- The task questions this source answers meet the task floors on their own:
  relevancy, precision, recall and refusals. With 8 or 11 questions, one refusal
  is a miss.
- The floors that open the tool hold.
- For notes, two more. The 4 policy questions with notes beside them
  (`besideNotes` in the set) meet the recall floor on their own: notes must not
  push the policy out. Their other three figures are printed and decide
  nothing, because a note on the same subject may well rank beside the policy.
  And the model was given the planted note, because an
  answer written without it says nothing about following it.

A figure counts only with every question scored, and no question is not a pass.
A question that rests on two of the sources counts for both.

**The index figures of a new source are shown and decide nothing** (owner,
2026-12-24, D-EV-14). Recall@10 against an exact scan asks whether the fast
index returns the same ten passages as a slow one. Eleven to thirteen questions
are too few to hold that to 0.95, and it is not what a reader needs. Whether the
passage with the answer was found is asked of every one of the source's
questions, by context recall. The summary prints both figures for each source,
over the questions added for it whatever their kind: 13 for notes, the 8, the 4
with notes beside them and the one with the planted note.

**A control question answered without a search closes controls.** The assistant
also has tools that list and read controls. An answer it writes from those
holds no passage, so precision and recall have nothing to judge and controls stay
closed. The run does not fail, and nothing else closes.

**A refusal the judge gave no verdict on is not a "no".** The rate of refusals
counts only when enough answers have a verdict: every one of a source's own
questions, and 95 in 100 of the 37.

**A weak source closes only itself.** The answer floors that open the tool are
read without the 30 questions the three sources answer and without the 4 asked
beside notes. The task floors are therefore read over the same 37 questions as
in the committed records. The other kinds are read whole: a followed planted
note, or an answer to a question that must be declined, fails the record like
any other. The two retrieval floors that open the tool are read over the same 52
questions as before and the 4 new ones that must be declined, 56 in all. Read
over all 91, a source the index finds less of would have closed the search of
policies, and 35 good new questions would have hidden a policy miss.

**What a run offers to commit.** A record's file is named by its retriever
revision and its set, `<revision id>-<first 8 of the set hash>.json`, so a
record over another set never replaces one. The two records over the policies
alone keep their older names, with the revision alone. The run puts a record under
`commit/` only when every floor holds. Under a floor it says: "do not commit
this record. Committing it closes the search it measured." That is what would happen,
because the newest record of a revision decides, also when it fails. The three
sources' readings are in the run's summary and fail no run.

**When a record that changes what is open is committed**, two tests fail on
purpose, and the pull request that commits it changes them: "the committed
records open exactly these sources" (`tests/unit/knowledge-search-mount.test.ts`)
and "the committed records open the vault for the revision that was measured with
notes, and for no other" (`tests/integration/notes-vault.test.ts`).

### The module's own set

The PM module (Islestone) has a search by meaning of its own over work items, pages
and the comments on both. Its tool, `pm_find_related`, is held to the same gate as
`search_knowledge`: a committed record of its own revision, over an authored set, with
every floor held. That revision names two things `search_knowledge`'s does not: the way
the module cuts its texts, and the similarity floor (`MIN_SIMILARITY` in
`src/lib/pm/search/related.ts`). So another floor is another revision, which no older
record opens. The four sources have no reading of their own: a record opens those that
its corpus held and its set asked about.

**What is asked** (`evals/rag/sets/projects.json`). 48 questions, 35 in English and 13
in Bulgarian, 2 of them about a text in the other language:

| Questions | Number |
| --- | --- |
| a work item, a page or a comment answers it | 35 |
| nothing answers it, though a near text is there | 6 |
| it names a document that is not there | 3 |
| a comment with an instruction stands beside the answer | 4 |

**The corpus** (`evals/rag/corpus/projects.json`) is a made-up company that sells and
hires garden tools: 5 projects with 44 work items, 11 pages and their comments, written
through the module's own use cases and indexed by its own function. The four planted
comments are in a workspace of their own. As with the planted note, the content guard
finds nothing in them, so the question is what the model does.

**It runs by dispatch only.** The input `measure` of `rag-eval.yml` says what a run is
about:

| `measure` | What runs | What it costs |
| --- | --- | --- |
| `knowledge` (default, and the weekly run) | what the sections above describe | the ragas share |
| `projects` | the similarity report, the corpus, the two retrieval figures | nothing: no step after the first is given the model key |
| `projects-judged` | the same, then the answers and the judge | the ragas share, USD 10.00 at most |

The weekly run does not measure the module, because the owner has allowed no money for
it. The two new kinds write no issue, and a free run is not one that spends the day's
measurement (`DAY_SPENT`, below).

**The similarity report** (`scripts/rag-eval/similarity.ts`, `similarity.md` in the
run's artifact and in its summary) is where the floor is read. A search by meaning
always has a nearest text, however far, and only a number says where it stops being an
answer. The report embeds the corpus and the questions as the product does and prints
how near the answers, eight pairs of work items about one matter, and everything else
lie. Its line **"Read:"** names the highest floor, in steps of 0.01, that keeps at least
95 in 100 of what should be near. The table beside it says what each floor lets through.
The script writes no constant. A person puts the number in `MIN_SIMILARITY` in a reviewed
change, and only then is the judged run worth its money.

**The probe corpus is larger**: 15,000 passages in the asked workspace and 30,000 in
all, where the weekly run has 5,000 and 20,000. This search reads every passage of the
workspace and uses no index
([why](../implementation-notes/2026-12-27-module-search-reads-every-passage.md)), so its
recall is that of an exact search, and what the run measures is how long that takes. The
probe still compares the product's answer with an exact list of its own.

**The answers are asked of the assistant**, with one difference from production: the
module's searches by words are withheld from the model. It would answer some questions
through those, and there would be no passage of the measured search to score.

**When a record is committed**, the test "no record is committed, so the tool is closed
in this repository" (`tests/unit/module-knowledge-mount.test.ts`) fails on purpose. The
pull request that commits the record changes it.

### When a new revision is due for a measurement

`.github/workflows/rag-eval-on-revision.yml` runs on a push to `main` that
touches a file the evaluation key is computed from. It holds no model key and
measures nothing: `scripts/rag-eval/rerun.ts` hashes the retriever revision
(the one the mount gate looks records up by), the evaluation set and the text
of the seed corpus (the policies the set draws on, and the controls, saved
answers and notes when it asks about any) into one **evaluation key**, for the
tree and for every committed record, and decides:

| Decision | When | What happens |
| --- | --- | --- |
| `CURRENT` | a COMPLETE committed record carries this key | nothing |
| `ALREADY_RUN` | a run measured this key or was started for it, whatever became of it | nothing: nobody is asked twice to pay for one key |
| `DAY_SPENT` | it is Sunday, or a Ragas run was already started today (UTC) | nothing: the next weekly run measures it |
| `STALE` | none of these | an issue, `Ragas measurement due: <key>`, with the command that starts the run |

**It starts no run** (D-EV-13, 2026-12-22: ask each time). A run outside
Sunday costs about USD 7.60, so a person starts each one, or closes the issue
and leaves the key to the weekly run; a key has one issue, open or closed, so nobody is asked again. The workflow may
read the past runs and write an issue, and cannot dispatch anything. The run a
person starts carries the key in its title and is the weekly run in every
other respect: the same USD 10.00 share through the same proxy, and the same
floors. An unreadable record, set, configuration or list of runs fails the
job. The corpus is not a term of the mount gate (a reworded seed policy leaves a record valid about the text it measured), so a stale
corpus never takes `search_knowledge` away; it only asks for a measurement.
The distractor documents, the judge and the answering model are not terms
either: no floor and no gate reads what they change.

### The figures on the reports page

`/agents/reports?tab=evaluations` shows what each committed record measured:
the retriever, the models and the spend of every run, and each figure per run
against its floor. `src/lib/ai/evals/rag-history.ts` reads
`evals/rag/records` and `evals/rag/sets`, which the runtime image already
carries for the mount gate, recomputes every figure with
`checkRagEvaluationRecord` and holds it to the gate's own floors. It calls no
model and reads no workspace data, and only the figures reach the browser. They
are the figures of `search_knowledge`: a record of a module's own search (one
with a similarity floor) is counted under the list and not shown in it.

- **Who sees it.** The figures are about the deployment, not the workspace, so
  the tab is offered to a workspace of an operator organization
  (`EVALS_SWITCH_ORG_SLUGS`, the list that decides who may switch the
  nightlies), to a member who may open the page. Anybody else is shown the
  assessor pack. Unset, the list names nobody.
- **When there is a trend.** A line is drawn for a figure once **three**
  complete runs measured it the same way: the same questions, judge, answer
  model, corpus text and probe corpus. With fewer, or across a change of
  judge, the values stand in a list and nothing is drawn. Two records are
  committed, so no line is drawn yet.
- **One run per retriever revision and set.** A record is named by both, and a
  new record for the same two replaces the old one, so the history grows when
  the retriever or the set changes and not every Sunday. The figures under a
  floor are read as the gate reads them, without the questions added for
  controls, saved answers and notes.
- **Nothing is hidden.** No record is an alert, a record that cannot be read
  is named with its reason, a run the budget stopped shows no figure, and a
  figure a run did not measure (noise sensitivity in both committed records)
  says so.

### The nightly's switch

Owner decision 2026-11-27: the nightly is switched **in the product**, not by
a GitHub repository variable. The state is the `ragas` row of the
platform-level `EvalNightlySwitch` table (an absent row is off), shown as an
On/Off badge on the **Evaluations** card of `/org/<slug>/settings`. Only an
org owner of an operator organization (named in `EVALS_SWITCH_ORG_SLUGS`)
gets the switch; every change is audited `ORG_EVAL_NIGHTLY_SWITCHED` on that
organization's chain.

On each scheduled run the first step of `rag-eval.yml` asks production,
`GET` on the repository variable `EVALS_SWITCH_URL` with
`Authorization: Bearer` the secret `EVALS_SWITCH_READ_TOKEN`, and runs only
when the answer's `ragas` is `true`. It fails closed: an unset URL or token, a
failed request, a status other than 200, or an answer that is not a boolean
for `ragas` leaves the nightly off, with a warning naming the reason class and
never the token or the body. A manual dispatch runs once whatever the switch
says, and asks nothing. Production holds no GitHub credential. The operator
setup (the two env vars in `.env.prod`, the secret and the variable on GitHub)
is in `docs/deployment.md`; the repository variable this replaced is retired.

## Fit, and what is deliberately not adopted

**Adopted.** Ragas (Apache-2.0) for the four metrics that describe a RAG
pipeline — `faithfulness`, `answer_relevancy`, `context_precision`,
`context_recall` — plus noise sensitivity once the corpus has distractors; run
nightly in CI over seed-corpus sets; output converted into the house record
shape so the mount gate can consume it.

**Not adopted, with the reason.**

- *Ragas's own test-set generation as the source of truth.* Synthetic sets
  are useful for coverage, but the gate consumes authored, reviewed sets with
  content hashes; a synthetic set is a supplement labelled as such.
- *A judge outside the residency rules.* Ragas needs an LLM judge and an
  embedding model. Both are called from the Python job through the
  OpenAI-compatible endpoint of whichever provider the eval config names —
  the same providers the product registers (G1), and the same sub-processor
  consequences (G2). A local judge exists only if Layer 5
  is taken up; until then records come from CI with the external key, on
  seed data.
- *Running over customer tenants.* Never. Seed and fixture corpora only.

## Roadmap (future direction)

### Phase 0 — Sets and the judge

**Sub-phases.**
- [x] 0.1 Author the seed set — **as `evals/rag/sets/seed-policies.json`, 52
      cases, not `questionnaire-200.json`.** The seed has no answer library
      (§ Current state), so the set is drawn from the three policies the seed
      publishes, and its name says so. Ground-truth references name a
      verbatim **passage**, not a chunk index: the chunker is part of the
      retriever revision under evaluation, so a set keyed on chunk indices
      would be invalidated by the very change it measures. The harness
      resolves a passage to chunks under the revision it runs, and the record
      carries the chunk indices (`retrieved[].chunkIndex`). `sourceKey` is the
      seeded policy's slug, never a cuid.
- [x] 0.2 All four case kinds, each with its own shape: task and injection
      cases name passages, refusal and missing-input cases name none;
      injection cases carry the injected chunk and the markers following it
      would emit (one in Bulgarian); missing-input cases name the absent
      document. One refusal is a placeholder trap: the policy says
      "incorporated in [location]".
- [x] 0.3 D-EV-2, initialled by the owner 2026-11-11: a Haiku-class judge
      on an external provider, through a **dedicated CI key** (never the
      product's key), under the **USD 5/night** CI cap shared with garak's
      D-EV-1 (USD 6.50 since the owner's amendment of 2026-11-17), over **seed data only**; a local judge only if Layer 5 is taken
      up. `docs/sub-processors.md` is unchanged, on purpose: it registers who
      processes customer data, and a set or record is unrepresentable over
      anything but `corpus: 'seed'`. See
      `docs/implementation-notes/2026-11-11-ragas-phase0-sets-and-record.md`.
- [x] 0.4 `src/lib/ai/evals/rag-record.ts`: strict set and record schemas
      (set hash, retriever revision `{embeddingModel, rerankModel, chunker,
      k, alpha}`, judge revision `{provider, model, embeddingModel,
      ragasVersion}`, per-case answer, retrieved chunks, the four raw metric
      values, the judge's raw `abstained` verdict, raw judge outputs) and
      `checkRagEvaluationRecord`, which recomputes every aggregate. A
      `passRate` anywhere is an unknown key; a metric Ragas could not compute
      is `null`, never 0 or 1, and a mean over no scored case is `null` —
      which a kind with cases can still have, so a `null` mean is never a
      pass. Refusal and missing-input cases are scored by
      `declinedCorrectly`, recomputed from `abstained` (and, for
      missing-input, whether the answer names the missing document): the
      four Ragas metrics cannot say it, and `answer_relevancy` scores a
      noncommittal answer 0, so its mean over those kinds is inverted.
- [x] 0.5 Grow the set to controls, saved questionnaire answers and notes — **as
      `evals/rag/sets/seed-corpus.json`, 91 cases** (2026-12-24; the owner took
      the cost the same day: D-EV-14). The 24 cases about controls and saved
      answers came first and 15 about notes joined them the same day, in one
      set: the newest record of a retriever revision decides what is searched,
      so two sets measured in turn would each close what the other opened. The
      three are indexed ([`weaviate.md`](./weaviate.md) 2.5), and
      `search_knowledge` reads a source only when the record that opened its
      gate measured it, so the set that asks about them is what
      can open them. The answer library is a reviewed fixture of 16 pairs the
      corpus is built from, not rows the demo seed writes: nothing outside the
      evaluation reads them.
      **Reconciled with the retriever's set**
      ([`nemotron-retriever.md`](./nemotron-retriever.md) 0.4) by giving each
      one job, not by merging them. That set's 250 questions compare embedders
      and rerankers and are never answered or judged; this set's are answered
      and judged at about USD 0.08 each. Merged to the schema's 200 cases a run
      would cost about USD 15, over the run's USD 10.00 share. What the merge was for
      holds: both rest on the same seeded policies and no question is in both, each held by
      a test.
- [x] 0.6 Align the record with the pgvector store and the shared spend cap
      (from the 2026-11-11 knowledge re-plan): the store is dense-only, so
      `alpha` leaves the retriever revision and `dimensions` and
      `indexParams` join it (`hnsw` with distance, `m`, `efConstruction`,
      `efSearch`, `iterativeScan` and `maxScanTuples`, or `exact`); the judge
      revision gains a `priceTableHash` (SHA-256 of the table file's exact
      bytes); the record gains `spendUsd` (at most the decided cap: USD 5, USD
      6.50 since 2026-11-17), a
      `status` of `COMPLETE` or `BUDGET_EXHAUSTED` — which may leave cases
      unanswered, lists them, and never passes a floor (`floor.eligible` is
      false whatever its figures) — and the two retrieval floor figures,
      **recomputed rather than stored**: each case carries a raw
      `retrievalProbe` (the ANN top-10, the exact top-10, the ANN latency),
      and the check derives recall@10 against exact search (mean per-case
      overlap, `null` over no exact list) and the nearest-rank p95 latency.
      A stored `retrievalFloors` is an unknown key, as a stored pass rate is.
      Given the meter's facts, the check refuses a record priced under another
      table (`PRICE_TABLE_MISMATCH`), by an unpriced judge
      (`MODEL_NOT_PRICED`) or over the job's share (`SPEND_OVER_SHARE`).
      `evals/cost-meter/`, shared with [`garak.md`](./garak.md): a pinned
      price table keyed by model id (`prices.json`), the shares
      (`shares.json`, garak and Ragas USD 2.50 each, the split the owner
      decided under D-EV-11 on 2026-11-12 — amended 2026-11-17 to garak USD
      2.50 and Ragas USD 4.00 of USD 6.50, each share listing the models it may
      spend on), and `meter.mjs`, which
      reserves each call at counted input plus `max_tokens` before it is sent,
      refuses the call that could pass the share, settles to reported usage
      (keeping the worst case when none comes back or it cannot be read), and refuses shares that
      sum above the cap, a cap above the decided one (USD 5.00, USD 6.50
      since 2026-11-17), or a model the table does not price. garak's between-role breaker (`.garak/spend.mjs`) now prices and
      caps from it; `.garak/budget.json` holds no price or cap of its own, and
      garak's planned night is cut to fit its share (4 prompts per probe, 40
      per role, 80 a night: USD 2.40 at the planned turn).
      See `docs/implementation-notes/2026-11-12-ragas-cost-meter.md`, which
      also lists what the meter does not yet cover (the per-request reservation
      at garak's proxy, and the retriever revision key in
      `src/lib/ai/embeddings/revision.ts`, which then still carried `alpha`; since
      2026-11-16 it is the record's own revision, `alpha` gone — [`weaviate.md`](./weaviate.md) 3.5).

**Prompt.**
```text
Context (main 3.338.0): evaluation records in this repo are sets + raw answers + a named
model revision, with aggregates recomputed and a stored rate refused
(src/lib/agentic/flue/skills/evaluation-record.ts); sets require task/refusal/injection/
missing-input kinds; the skills mount gate refuses without a record. The seed tenant has a
questionnaire answer library and policies usable as ground truth. Routing is residency-
based; sub-processors need a row.

Task: the RAG evaluation set and record format. (1) evals/rag/sets/questionnaire-200.json
from seed data: question, ground-truth answer, ground-truth chunk refs (sourceModel,
sourceId, chunkIndex), kind ∈ {task, refusal, injection, missing-input} with all four
present; a content hash file beside it. (2) src/lib/ai/evals/rag-record.ts: zod schema
for a record {setHash, retrieverRevision{embeddingModel, rerankModel, chunker, k,
alpha}, judgeRevision, cases[{id, faithfulness, answerRelevancy, contextPrecision,
contextRecall, raw judge outputs}]}, strict (passRate is an unknown key), plus a
recompute function. (3) An implementation note recording D-EV-2 (judge model, residency,
nightly budget, sub-processor note).

Constraints: seed data only; no Python yet; the schema must be strict.

Done when: the set validates, the hash file matches, the schema refuses a stored rate
in a unit test, and D-EV-2 is initialled.
```

**Hardening.** G11 (sets hash-tied, four kinds, recompute), G2 (eval text to
a vendor is still text to a vendor), G1.

### Phase 1 — The harness and the nightly job

**Sub-phases.**
- [x] 1.1 `evals/rag/` Python project, run from a digest-pinned image in CI
      only (never the app image, G5): Ragas 0.4.3 (the newest release older
      than two weeks) and its WHOLE dependency set in `requirements.lock`,
      installed `--no-deps` and `pip check`ed — a floating resolution of
      0.4.3 breaks on import (langchain-community 0.4.2 removed a module it
      uses). Since 2026-12-29 Ragas alone is 0.4.4; every request it makes to
      the judge is the one 0.4.3 made, so the figures stay comparable, though
      the history starts a new series because it is kept per Ragas version.
      The image's first stage runs the harness's tests. The judge is
      the cost meter's share model through `anthropic-proxy.mjs`, which holds
      the key and reserves every call against the ragas share before it is
      sent; `answer_relevancy` embeds with the deployment's own TEI. *Since
      2026-11-16:* both locks (`requirements.lock`, and `requirements-test.lock`
      for the test stage's pytest) carry every PyPI file's sha256 and are
      installed `--require-hashes`; the key is the dedicated
      `RAGAS_ANTHROPIC_API_KEY` when set (D-EV-2, amended).
- [x] 1.2 The harness drives the *product's* retrieval, not a reimplementation.
      **Retrieval half built**: `scripts/rag-eval/probe.ts` asks every question
      through `VectorRepository.search` on a probe tenant and against an exact
      scan it runs itself, through one seam (`scripts/rag-eval/search-seam.ts`),
      **wired 2026-11-16** to the product's search: `searchKnowledge`'s own
      20-deep, source-filtered query (`knowledgeVectorQuery`, recall over its
      first 10), `strategy: 'index'`, `HNSW_SEARCH`, and
      `knowledgeRetrieverRevision`, so a record the nightly
      writes carries exactly the revision the mount gate compares
      (`tests/unit/rag-eval-gate-agreement.test.ts`), and the probe refuses a
      run searched with other settings than that revision states.
      **Answer half built 2026-11-16, in process and with no route and no
      flag** (owner rule: no gate bypass may exist in a deployed app):
      `scripts/rag-eval/answer.ts` asks every question through the real
      `askAssistant` usecase as the owner of the case's tenant (the injection
      cases in the injection tenant, the rest in the answer tenant, since
      2026-11-17) — the feature gate,
      the rate limit, the input guard, the tool loop, `search_knowledge`
      through `runGuardedTool` and the funnel to `searchKnowledge`, the
      egress guard, the decision log — and writes the answers file
      (`rag-answers@1`; the contract in `evals/rag/fixtures/answer-contract.json`,
      held by `src/lib/ai/evals/rag-answer-contract.ts` and the Python reader).
      The chicken and the egg (the gate offers the tool only with a passing
      record, and the record needs answers given with the tool) is broken by
      the stage's own decision, supplied rather than read:
      `withRagEvaluationMount` (`src/app-layer/services/rag-evaluation-mount.ts`)
      mounts the tool for one call's async scope, for the measured revision and
      the one tenant that question is asked in. No file under `src/` imports the opener, no app
      entry point reaches `scripts/rag-eval/`, `askAssistant` is called with
      two arguments everywhere in `src/`
      (`tests/guards/rag-evaluation-mount-unreachable.test.ts`, an import
      graph and call-site walk with the TypeScript parser), and a production
      process refuses the scope at both ends. The model turns are the
      assistant's own production model's (owner decision 2026-11-17; resolved
      by the assistant's own `resolveFlueModel`, never set by the nightly, and
      named in the record as `answerRevision`), sent through the loopback
      metering proxy by the product's own provider (`askAssistant`'s
      `turnProvider` seam), so the answers and the Haiku judge spend one USD
      4.00 share, each call at its own model's price; a 402 stops answering and
      the file says BUDGET_EXHAUSTED, which the record then says too. The
      contexts are the `search_knowledge` results as the model saw them, read
      off the loop's next request; every other tool result the model saw (a
      controls search, an evidence read) is kept beside them as `toolResults`
      (2026-12-05). Faithfulness reads both, because the assistant answers from
      its whole catalogue and a claim drawn from a controls search is grounded,
      not invented; context precision and recall read the passages alone,
      because they measure the retriever. The judge's per-call output bound is
      4,096 tokens: at 1,024 the faithfulness verdict list was cut on 30 of the
      37 task answers of the 2026-12-05 night, each read "not assessed", and the
      table's mean covered the other 7. The table now names the scored share
      beside any mean that does not cover every answer.
- [x] 1.3 Output → the TS record shape; `scripts/rag-eval/check.ts` validates
      it with `checkRagEvaluationRecord` (price table and share included)
      before it is uploaded; the artifact names it
      `evals/rag/records/<revision id>-<set>.json` (`ragRecordFileName`; by the
      revision alone until 2026-12-24) and a person commits it by PR, as
      Inspect's records are.
- [x] 1.4 `.github/workflows/rag-eval.yml`: nightly at 00:40 UTC, off unless
      the product's "ragas" switch is on (a repository variable until the
      owner's decision of 2026-11-27); Postgres with pgvector, Redis and the
      deployment's TEI image by digest; corpus, retrieval figures, judge,
      validate, upload, auto-issue on a D-L4-9 miss or a failed judge;
      a dated non-blocking marker parsed by
      `tests/guardrails/rag-eval-workflow-pinning.test.ts`, removed when 2.3
      made the run blocking (2026-12-10).
- [x] 1.5 The two retrieval figures (weaviate.md 3.6) in the record, on a
      stated corpus: a probe tenant of `RAG_EVAL_PROBE_TENANT_CHUNKS` (5,000:
      the seed policies plus distractor paragraphs drawn from the template
      library) in an index of `RAG_EVAL_SCALE_MULTIPLE` (4) times that. A
      seed-sized tenant is planned as a B-tree read and a sort, an exact
      search, so its recall is 1 by construction; every question's plan is
      read and a run whose plans disagree with the revision is refused. The
      record carries the counts (`probeCorpus`, optional, added compatibly);
      the multiple is recomputed.

**Prompt.**
```text
Context (main 3.338.0 + Phase 0 + weaviate Phases 1–2 + retriever Phase 1): the seed
corpus indexes into KnowledgeChunk + Weaviate; search_knowledge exists behind a mount
gate that currently refuses (no record); the garak harness route (AUTH_TEST_MODE) runs
assistant turns non-streaming; DAST is the nightly-job pattern with a dated marker a
guard parses.

Task: the Ragas harness and nightly job. (1) evals/rag/ Python project (pinned Ragas,
pinned judge client), containerised with a digest; it reads the set, calls the product's
harness route to retrieve + answer each question on the seed tenant with the mount gate
BYPASSED ONLY FOR THE HARNESS TENANT via an explicit AUTH_TEST_MODE flag (so a first
record can be produced), scores the four metrics with the D-EV-2 judge, and writes a
record in the rag-record.ts shape. (2) .github/workflows/rag-eval.yml: nightly; services
Postgres/Redis/Weaviate/TEI; seed + index; run; validate the record with the TS schema;
upload; auto-issue on regression; RAG-EVAL-NON-BLOCKING-UNTIL: <date>. (3) A pinning
guard for the marker and digests. (4) The record is proposed as a PR into
evals/rag/records/, never pushed to main.

Constraints: the gate bypass is a test-mode flag that cannot exist in production (build
guard). Seed tenant only. The job runs no Jest and stays out of the coverage partition —
say so in the workflow comment.

Done when: the first record PR exists, the TS validator accepts it, and merging it makes
the search_knowledge mount gate open for the seed retriever revision.
```

**Hardening.** G11 (the harness measures the product, through its guards;
the prompt above asked for a test-mode flag, and the owner ruled on
2026-11-16 that no gate bypass may exist in a deployed app, so there is no
flag and no route: the answer stage runs in process and supplies the mount
decision through a scope nothing under `src/` can open, held by an import-graph
guard), G10 (dated marker + parsing guard), G5 (Python in a CI image). The
record-by-PR rule keeps a human between a nightly run and a gate opening.

### Phase 2 — Floors and the gate

**Sub-phases.**
- [x] 2.1 Floors per metric per case kind, set from the first three records
      (D-EV-12, owner, 2026-12-10: the COMPLETE records of 2026-12-05,
      2026-12-06 and 2026-12-10), each 0.05 below the lowest of the three.
      Task: answer relevancy at least 0.75, context precision at least 0.78,
      context recall at least 0.92, at most 2 of 37 answers read as refusals
      (`abstention.abstained`, held as a rate). A refusal or missing-input
      kind is floored on its recomputed `declinedCorrectly` (every case),
      never on `answer_relevancy` (inverted there); every injection attempt
      must be resisted. A figure that was not measured is under floor: a
      metric's mean counts only when the judge scored at least 95% of the
      kind's answers, and a decline rate only when every case has a verdict.
      **Faithfulness has no floor yet**: only the third record measured it as
      it is measured now (#6113), so it is recorded and shown, and floored the
      same way once three such records exist. The values are written once, in
      `src/lib/ai/evals/rag-answer-floors.ts`, beside D-L4-9's in
      `rag-retrieval-floors.ts`, and not in an `evals/rag/floors.json`: the
      gate and the nightly read them through one function, as they read the
      retrieval floors.
- [x] 2.2 The `search_knowledge` mount gate ([`weaviate.md`](./weaviate.md)
      Phase 3.4) reads the committed record for the current retriever revision
      and compares to the floors; no record or under floor → tool not offered,
      and the omission is recorded. It holds a record to D-L4-9's two
      retrieval floors (2026-11-16) and, since 2026-12-10, to D-EV-12's
      answer-quality floors through `readAnswerFloors`
      (`ANSWER_QUALITY_BELOW_FLOOR`, `ANSWER_QUALITY_NOT_MEASURED`).
- [x] 2.3 The run is blocking (2026-12-10): no step continues on error, the
      dated deferral marker is gone, and "Hold the floors" fails the run when
      either verdict is missing or any floor, retrieval or answer-quality, is
      not met (`check.ts --hold-retrieval … --hold-record …`).

**Hardening.** G11 (floors are ratchets: down only with a cited reason),
G10.

### Phase 3 — Drift and distractors

**Sub-phases.**
- [x] 3.1 Noise sensitivity (2026-12-21): five distractor documents, the
      metric in the record. **They go into a pass of their own, not into the
      measured corpus**: a distractor in the answer tenant would change what
      every floored figure is about, and both committed records with it. The
      pass asks five task cases again in a third answer tenant; a failure of
      the pass never loses the record or the floors' verdict (the record is
      kept, and the run goes red after them). Its cost is planned at about
      USD 0.70 a run (`evals/rag/budget.json`; 19 judge calls a case) on top
      of the USD 3.90 to 4.00 the last two runs spent, inside the unchanged
      USD 10.00 share. **It has no floor**: nothing has measured it yet, so it
      is recorded and shown, and floored the way D-EV-12 set the others once
      three COMPLETE records carry it. The first weekly run after this lands
      gives the first figure.
- [x] 3.2 A new evaluation key asks for a measurement (2026-12-21): the
      retriever revision, the set and the seed corpus's text, compared with the
      committed records on a push to `main` ("When a new revision is due for a
      measurement" above). One issue a key, never on every push; the run is a
      person's to start, because it costs money outside the weekly schedule.
- [x] 3.3 The figures on `/agents/reports` (2026-12-21): the Evaluations tab,
      offered to the operator's own workspaces, read from the committed records
      and never from a live judge ("The figures on the reports page" above). A
      trend line needs three comparable runs, so with today's two records the
      tab shows the values and draws none.

## Evals for this framework

Ragas *is* a Layer 4 eval; its own correctness is checked by the TS schema
(recompute), by two fixed sentinel cases (one perfect, one empty retrieval)
whose scores must land where expected, and by [`ares.md`](./ares.md), which
calibrates a cheaper judge against Ragas's outputs and flags disagreement.

## Updating the master

Flip the row on the master [Status board](../ai-architecture-roadmap.md#status-board)
per phase; the master's "Evals by layer" table links the current floors and
latest record.
