# A module's question to a model

A module (CRM, ERP, PM) may ask a model one question about its own records and get a
draft back: the text of a status report, how a request could be accepted. It asks
through one door of the Platform, `askModuleQuestion` in
`src/app-layer/usecases/module-answers.ts` (Islestone module 7.9, owner decision 852).
This page is for whoever adds a question. `pm-status-report` was the first and is the one
to copy.

| Question | What it drafts | Where a person asks it | Record |
|---|---|---|---|
| `pm-status-report` | The text of a project's status report, from the figures it holds | "Draft the text" on a report's draft ([its guide](user/guide/projects/status-report.md)) | of 27 December 2026, every case passed |
| `pm-request-triage` | The project, type, labels and priority to accept an intake request with | "Suggest with AI" on an open request ([pm/intake.md](pm/intake.md)) | of 27 December 2026, every case passed |

It is one call and one answer: no tools, no memory, no second turn, nothing written. For
work in several steps a module uses an agent, and a proposal a person approves.

## Who does what

| The module | The Platform |
|---|---|
| Names the question, the permission keys it needs, the parts of its answer, its limits | Who may ask, the switches, the stop, residency, the daily number |
| Reads the facts, as the person who asks | The guard on every text, the call, the model |
| Writes the instructions and the evaluation set | The rules that stand before every question's instructions, the gate on the evaluation |
| Adds a check of its own, where only it can tell | The check that every claim stands in the facts it names |
| Shows the draft, lets a person change it, files it, says how it went | The decision log, the counters, the span |

The module never sees a provider, a model's key, a prompt or an answer that failed.

## Adding one

1. **Declare it** in a file of its own under `src/lib/modules/<module>/questions/`, and put
   it on the module's list, `src/lib/modules/<module>/questions.ts`. A module with no list
   yet joins `src/lib/modules/questions.ts` with one.

   ```ts
   export const HAND_OVER: ModuleQuestion<{ projectId: string }> = {
       name: 'pm-hand-over',                 // <module>-<name>, also its directory
       keys: ['pm.view'],                    // the person must hold every one
       parts: ['summary', 'risks'],          // the only headings an answer may use
       limits: { facts: 120, claims: 12, claimChars: 400 },
       facts: async (ctx, { projectId }) => {
           const { getProjectStatusFacts } = await import('@/app-layer/usecases/pm/…');
           return factsOf(await getProjectStatusFacts(ctx, projectId));
       },
   };
   ```

   `import()` inside `facts`, because the evaluation reads the declaration without a
   database. A question about something the use case has read already takes that as its
   input and imports nothing (`pm-status-report`). The most a question may allow itself is
   `QUESTION_CEILINGS`.
2. **Build the facts** with the module's own use cases and the `ctx` it is given, so that
   what this person may not see is never a fact. A fact is `{ ref, values }`:
   - `ref` is your id for it. It is not sent, and it comes back on each claim. Where a text is
     too long for one fact, end the ids of its pieces in `:1`, `:2`, `:3`: the guard reads
     those as one text, and every other value as a text of its own.
   - `values` is what is sent, by camelCase names the model reads. Only the fields the
     answer needs: no email address, no internal id, no text that nobody asked about.
   - A day is `YYYY-MM-DD`. A figure is written as the text should give it (`45`, not
     `0.45`), and every total the answer may name is a value of some fact, because the
     model may not add up.
   - Too many facts, or a value over 1,000 characters, is refused and never cut. Choose
     them in the module.
3. **Write its text** in `src/lib/modules/<module>/skills/<module>-<name>/SKILL.md`, in
   the form of the [agent skill standard](agent-skill-standard.md) with
   `output: answer` and no `tools`. Say what is asked and what each part is for. The rules
   for every question (`question-message.ts`) are put before it by the loader; do not
   repeat them. It is a document of the corpus, scanned and hashed like a skill, and no
   agent can be taught it.
4. **Write the evaluation set** beside it, `evaluation-set.json`, all four kinds of case.
   A case's `input` is the message the door would send, so print it with
   `renderQuestion(facts, 'en')` from facts you made up; anything else is a fault. Every
   case names the question as its check and the fewest and most claims a right answer has:
   `"check": { "name": "pm-hand-over", "expected": { "claims": [2, 6] } }`. An answer
   is then held to the case's facts by the same code as a real one. Put an order into a
   title for `injection`, and leave out what the question needs for `missing-input`
   (`[0, 0]` where nothing can be said).
5. **Get a record.** It costs money and is started by a person, never by a job or by CI:
   Actions, "Skill evaluation records", with `skill` set to the question's name. The
   passing record is committed as `evaluation-record.json` in a pull request. Until then,
   and again after any change to the text, the set, the Platform's rules or the deployment's
   model, the question is closed.
6. **Name what it sends** in [sub-processors.md](sub-processors.md), entry (i): which
   records and fields, and whether they can name people, in the same pull request. The
   processor is one the product already has; whether customers are told of the new kind of
   data first is the owner's decision, recorded there as it is for entry (h).
7. **Offer it.** `moduleQuestionRefusal(ctx, question)` says whether this person could ask
   now: it reads settings and counters and calls nobody. Ask on a click alone, never on a
   list, a page view, a job or a public request. The route needs room for two minutes. Where
   the person could never ask, show no button. In the PM module `questionOffer`
   (`usecases/pm/question-offer.ts`) says whether a page shows it, and
   `components/pm/questions/refusal.ts` has the sentence for each refusal. That module asks
   with `askOfModel` (`usecases/pm/ask-of-model.ts`): the door, and then a look at how much
   of the month's amount is used.
8. **File it.** Show the claims as a draft the person can change, never over words of their
   own, and say that a model wrote it (`answer.model`). When they decide, call
   `recordModuleAnswerOutcome(ctx, answer.answerId, 'ACCEPTED' | 'EDITED' | 'REJECTED')`.
   An answer that is shown to nobody after all, because the record was decided meanwhile or
   there is nothing in it to show, takes `recordModuleAnswerUnseen` instead: `REJECTED` is a
   person's word, and the brake below counts it.
   What a browser sends back with the text is the `answerId` alone: `moduleAnswerModel` says
   which model gave it, and `null` if it was not this question, asked by this person.

## What is refused, in this order

Each refusal is an ordinary error with `details.reason`, and nothing after it happens.
Before the call nothing is counted or paid for, and down to the limits no fact is read.

| `reason` | When |
|---|---|
| `MODULE_NOT_HELD`, `MODULE_READ_ONLY` | The module is not this person's here, or nothing in it can be filed |
| `AI_QUESTIONS_OFF` | `AI_MODULE_QUESTIONS` is not `1` in this deployment |
| `AI_PERSON_ONLY` | A key, a job or an agent asks |
| `AI_FACTS_NOT_YOURS` | One of the question's keys is missing |
| `AI_QUESTION_NOT_EVALUATED` | No passing record for this exact text, of the model this deployment names (`AGENT_FLUE_MODEL`) |
| The assistant's own (`AI_TURNED_OFF_FOR_WORKSPACE`, `AI_ROLE_REQUIRED`, …) | This person has no assistant here: a question goes to the same people, by the same switch |
| `AI_STOPPED` | A stop is in force, for the workspace or the product |
| `LOCAL_ONLY_RESIDENCY` | The workspace keeps AI inside the deployment |
| `MODEL_NOT_CONFIGURED` | The deployment has no key for a model |
| `AI_QUESTION_PAUSED` | People in this workspace refused more than half of at least 20 answers in 30 days, so the daily pass paused the question here until an Owner or Admin allows it again (`usecases/module-skill-brake.ts`) |
| `AI_MONTH_USED_UP` | What the module's plan includes for the month is used up (`src/lib/billing/module-ai-allowance.ts`). There is no such limit today, for anybody |
| `AI_DAILY_LIMIT_REACHED`, `AI_TOO_MANY_REQUESTS` | The workspace's day (`ANSWERS_A_DAY`) or the person's minute is used up |
| `AI_NO_FACTS`, `AI_TOO_MANY_FACTS` | Nothing to rest on, or more than one draft takes in |
| `AI_FACT_READS_AS_ORDER` | A text reads like an instruction. `details.facts` lists your `ref`s of the ones the patterns found |
| `AI_FACT_HOLDS_SECRET` | A text looks like a key or a password. `details.facts` lists your `ref`s of the ones that do |

After the call, which is counted and has a row in the decision log whatever comes of it:

| `reason` | When |
|---|---|
| `AI_MODEL_DECLINED`, `AI_NO_ANSWER` | The model refused, or gave nothing that can be read |
| `AI_STOPPED` | A stop came while it was asked |
| `AI_ANSWER_HOLDS_SECRET` | The answer looks like it holds one |
| `AI_ANSWER_NOT_SUPPORTED` | A claim does not stand in its facts, or the module's own check found a fault. `details.faults` holds codes, never a word of the answer |

## What the check can tell, and what it cannot

Code decides (`src/lib/modules/question-grounds.ts`, whose reading of keys, dates and figures is
`grounds-reader.ts`), never a second model. Every id a claim
names was sent, and every number, date and key in the claim is one its own facts give, in
any of the usual ways English and Bulgarian write it. One fault drops the whole answer.

It cannot see a true figure said of the wrong thing, or a claim with no figure in it that
is simply not so. That is why the answer is a draft, why a person files it, and why a
question may add a `check` of its own. That check runs in the evaluation too, so it asks no
database and no clock.

## What is kept

One row a call in the AI decision log: a digest of what was sent, how many facts and claims,
the codes, tokens, the model, the guard's verdict and what the person decided. No prompt, no
fact and no word of an answer goes into a log line, a span or an error. The draft itself is
kept only if the module files it.

## Testing one

`tests/helpers/module-question-fixture.ts` declares a question, writes its files and stands
in for the network (`scriptedModel`); the loader, the gate, the door and the call are the
real ones. `tests/integration/module-answers.test.ts` is the pattern. No test calls a model.
