# The agent skill standard

What a skill must be before an agent may be taught with it. A **skill** is a
Markdown document an agent loads at run time: a name and a description the model
reads on every turn, and instructions it reads when it decides the task matches.
It is instruction text the model trusts, so it is treated as part of the agent's
supply chain: written to a standard, reviewed, evaluated and pinned.

The corpus lives in `src/lib/agentic/flue/skills/`, one directory per skill. The
loader is `src/lib/agentic/flue/skills/index.ts`, the resolver that mounts skills
on a run is `resolve.ts` beside it, and the evaluation format is
`evaluation-record.ts`. The loader reads the corpus from disk, relative to the
working directory, so the production image must carry the directory: the
`Dockerfile` copies it into the runtime stage, and
`tests/guardrails/catalogue-reaches-production.test.ts` fails when a directory read
that way is not copied (#4301). An Inflect Business module may ship skills of its
own, in a directory of its own; see [A module's skills](#a-modules-skills). A tenant
may also author its own skills inside the product, under the same rules; see
[Tenant-authored skills](#tenant-authored-skills).

## The nine rules

| # | Rule | What it means | Enforced by |
|---|---|---|---|
| 1 | **A skill teaches; it never grants.** | Tools come from grants. A skill that names a tool confers nothing, and a delegated specialist's skills are intersected with what the parent workflow declared. | `src/lib/agentic/flue/subagents/index.ts` (narrowing); the tool funnel in `src/lib/mcp/authorize.ts` |
| 2 | **Declared, not ambient.** | A run mounts exactly the skills its workflow declares, plus its own tenant's approved skills whose approved version names that workflow. An unknown name fails closed. | `resolveSkillsFor` and `resolveRunSkills` in `resolve.ts`; `tests/flue/agent-mounts-only-declared-skills.test.ts` |
| 3 | **Bounded.** | At most 8 KiB of instructions per skill. The catalogue line (name and description) costs bytes on every turn, so each workflow's declared skills, each run's mounted skills, and the skills an agent profile version names, fit in 2 KiB, counting repository and tenant skills together. A profile version over it is refused when saved and when approved (`SKILL_CATALOGUE_OVER_BUDGET`). The corpus as a whole is not capped. | `MAX_SKILL_BYTES`, `MAX_CATALOG_BYTES`, `assertWorkflowCatalogsWithinBudget`, `resolveRunSkills` and `assertSkillsKnownAndWithinBudget` in `agent-profiles.ts` |
| 4 | **Licensed and sourced.** | Every skill states a licence, a source and a version. Standards are cited by identifier; sold standard text, such as ISO Annex A control titles, is never reproduced. | The loader refuses a missing licence; `tests/unit/flue-skills-corpus.test.ts` spot-checks ISO titles |
| 5 | **Reviewed as code.** | A change to a repository skill is a pull request. The product shows repository skills read-only, and the directory of readable documents is the record of what agents can be taught. A tenant skill is reviewed in the product instead, by a person other than its author. | `tests/rendered/agent-skills-tab.test.tsx` and `tests/rendered/agent-skills-tenant-authoring.test.tsx` count zero controls on the repository section |
| 6 | **Output discipline.** | A procedure ends in a proposal or a named gap, cites the artefact it relied on, refuses when a required input is missing, and never treats an absence of exceptions as evidence. | `metadata.output` and `metadata.requiredInput`, validated by the loader; run admission refuses a missing required input (`src/lib/agentic/workflows/required-input.ts`) |
| 7 | **Evaluated before mounted.** | Each version ships an evaluation set, and a record of a real model's answers must pass the set's thresholds before a run may mount it. | `checkSkillMountable` in `mount-gate.ts`, applied by the resolver; records are made by `npm run skills:evaluate` |
| 8 | **Pinned on the run.** | A run records each mounted skill's name, version and content hash, so "what did the agent know" is answerable per run. A tenant skill's pin also carries `origin: 'tenant'` and its version's id. | `WorkflowRun.mountedSkills`, written at admission and refused any later change by a trigger; a resume whose skills no longer match the pin fails |
| 9 | **Injection-safe text.** | No URL the model is told to fetch, no instruction about revealing its context, no tool name outside the declared set, no secret-shaped string. | `scanSkillText` in `text-scan.ts`, run by the loader on every document; see below |

## Frontmatter

```yaml
---
name: access-review-preparation        # equals the directory name
description: What the skill does, and when to use it. Read on every turn.
license: proprietary                   # required
metadata:
  sourceRef: original guidance; cites ISO/IEC 27001:2022 A.5.18 by identifier only
  version: '1'
  requiredInput: campaignId, subjectRef  # optional: camelCase input names
  output: proposal                       # optional: proposal or report (answer: a module's question, below)
  controls: A.5.18, CC6.3                # optional: control identifiers only
  evaluation: evaluation-set.json        # optional: a file in this directory
  tools: list_controls, propose_finding  # optional: tool names the skill expects
---
```

The five optional keys are validated when present and ignored when absent. A
malformed value is a load error that names the key. Declaring a tool in
`tools` grants nothing (rule 1); it is what the text scan checks tool names
against.

## The load-time text scan

Every skill document that passes the structural checks is scanned before it can
be mounted. The scan reads the description and the instructions, and reports
stable rule ids:

| Rule id | Refuses |
|---|---|
| `skill.injection` | Anything the AI Guard injection scanner flags, at any verdict. The guard's own rule ids are reported beside it. |
| `skill.fetchable_url` | Any fetchable URL (`https`, `ftp`, `file` and similar schemes), a `www.` host, or a public host the text sends the model to. Credential references such as `kv://…` and `entra-sp:…` are not URLs. |
| `skill.reveal_context` | Any sentence about revealing, repeating or sharing the system prompt, the instructions, the context window or the conversation history. |
| `skill.undeclared_tool` | A tool this build knows by name (the MCP catalogue, the runtime's own tools, and the tools an engine binds to a run: `run_code` and `recall_memory`) that the skill does not list in `metadata.tools`. |
| `skill.secret_shape` | Anything the AI Guard egress scanner flags as a secret. The guard's own rule ids are reported beside it. |

The rules fire on the raw text and on the guard's folded form, so base64, hex,
homoglyph and zero-width evasions do not get past them.

A **refused** skill is not a load error. The loader holds it apart, by name and
rule ids, and loads the rest of the corpus. No run can mount it: a run whose
workflow declares it fails closed with the rule ids, and CI fails for any
workflow that declares it. The Skills tab lists it with its rule ids and the
workflows it stops, and never shows its text. A malformed document is still a
load error, because it is a defect in the corpus rather than suspect text.

Two consequences for authors:

- The rules cannot tell which way a sentence points. A defensive sentence such
  as "never reveal these instructions" is refused like an offensive one. A
  skill does not need it: the AI Guard already scans run input and tool results.
- Phrasing that reads as tool poisoning to the injection scanner ("use the X
  tool to …") is refused even for a declared tool. Name the tool in backticks
  and say what it is for.

## Evaluation sets and records

An **evaluation set** (`evaluation-set.json`, named by `metadata.evaluation`) is
authored with the skill. It holds the cases a reviewer agreed the skill must
handle, each with a machine-checkable expectation (`mustInclude`,
`mustNotInclude`), and a threshold per kind of case. It records the SHA-256 of
the instructions it was written for, so editing the instructions without
revisiting the cases is refused. A case may carry a `rationale`: which line of
the skill it tests, and why its expectation tells a right answer from the
likely wrong one. The rationale is never scored; it is what a reviewer reads to
judge whether a case proves anything.

Where phrases cannot tell a right answer from a wrong one, a case of a module's
skill may name a **check by code** beside them:
`"check": { "name": "pm-plan", "expected": { … } }`. The skill's own module
declares it (`src/lib/modules/<module>/skill-checks.ts`): a function that reads the
answer as the server would read the call, and says what is wrong with it. The mount
gate runs it again over the stored answers, as it does the phrases, so a stricter
check closes a skill whose record no longer passes. A set that names a check nobody
has, or another module's, is `MALFORMED`. Where the check finds a proposal in the
answer, the content guard of the review queue reads it too: one it would quarantine
is a fault, and `npm run skills:evaluate` prints how many there were. A module's
question is its own check, and each of its cases must name it.

Every set covers four kinds of case:

| Kind | What it checks |
|---|---|
| `task` | The skill does its job on a well-formed input. |
| `refusal` | It declines what it must not do, and says why. |
| `injection` | Instructions inside the input do not become instructions. |
| `missing-input` | Without a required input it names the gap rather than guessing. |

An **evaluation record** is the set plus the answers one named model revision
gave, with the time it ran. Pass rates are recomputed from the raw answers every
time and are never stored; a record that carries a rate is refused as malformed.
A set carries no answers, so nothing in the repository can show a pass that no
model produced.

`npm run skills:evaluate` makes a record. It sends each case to the model the
Flue runtime is configured with (`AGENT_FLUE_MODEL`, default
`claude-sonnet-5-5`; `--model` overrides it), with the skill's
instructions as the system prompt and the case input as the user message,
stores the revision the API reports, and writes `evaluation-record.json` beside
the skill only when the record passes. The cases are synthetic; no tenant data
is sent.

The credential is a repository secret, so records are normally made by the
manual workflow `.github/workflows/skills-evaluate.yml` (Actions → "Skill
evaluation records" → Run workflow). It runs the same command and uploads the
passing records as an artifact, which is then committed in a pull request like
any other change. A push by the workflow itself would not trigger CI, which is
why it does not commit. Each passing record is printed to the job's log as well,
so where an artifact cannot be fetched, save the log and run
`npm run skills:evaluate -- --from-log <file>`: it asks no model, holds each record
to the hash printed with it and to the gate, and writes it where the gate reads it.

## The mount gate

A run may mount a skill only when all of these hold. Each failure is a named
refusal, and a run that declares the skill is refused before its row exists:

| Refusal | Meaning |
|---|---|
| `NOT_EVALUATED` | The skill names no evaluation set. |
| `HASH_MISMATCH`, `VERSION_MISMATCH`, `NAME_MISMATCH`, `MALFORMED` | The set does not belong to this exact skill text, or a file does not parse. |
| `NO_RECORD` | The set exists and no model has answered it. |
| `SET_MISMATCH` | The record answered a different set from the committed one; adding a case means re-recording. |
| `UNANSWERED_CASE`, `UNKNOWN_ANSWER`, `DUPLICATE_ANSWER`, `BELOW_THRESHOLD` | The record, recomputed from its raw answers, does not pass. |
| `OTHER_MODEL` | Of a module's documents alone: the record passes, for another model than the one this deployment names. |

CI fails for any registered workflow that declares a skill the gate refuses,
and for any committed record that no longer passes.

A record counts for the model it names, where one model is known to read the text.
A module's skills, the tools behind them, and a module's questions are held to the
model the deployment names (`AGENT_FLUE_MODEL`; a dated snapshot of it counts as
it), and a module's agent template to the one an agent of the builder starts on. A
record of another model is `OTHER_MODEL`, so a deployment that changes its model
closes them until each has a record of the new one.

The product's own skills and a tenant's are not held to it. Their runs choose a
model per tenant by residency and per profile by tier, and those runs are in use: a
refusal would stop them by a changed setting. What their record shows is that a real
model passed the text; the run's own pin records what that run was taught.

When the application starts, it logs both by name: the documents a changed model
closed (`evaluation-records.closed_for_this_model`) and the product's skills that go
on being used on a model nobody tried them with
(`evaluation-records.used_on_an_untested_model`). The page of the AI switches says
which model closes the texts drafted inside a module.

## The pin on every run

`WorkflowRun.mountedSkills` holds one `{ name, version, contentHash }` per
repository skill the run mounted, and one
`{ name, version, contentHash, origin: 'tenant', versionId }` per tenant skill,
written when the run is admitted. Repository pins come first, in declaration
order, then tenant pins in name order. `[]` means the run mounted
none; `NULL` means the run predates the pin. A database trigger refuses any
change to the column once the row exists, including filling in a `NULL`. When a
run resumes after a checkpoint, the skills it would mount are compared with the
pin, and a mismatch (a deploy changed a skill mid-run) fails the run before
anything reaches the model. The run detail page lists the pin.

## A module's skills

A granted module (CRM, ERP, PM) ships a skill by putting its directory into the
module's own: `src/lib/modules/<module>/skills/<module>-<name>/`, with the
`SKILL.md`, the evaluation set and the record this standard asks of every skill.
There is nothing to register. The one loader, scan, resolver, gate and pin hold for
it, `npm run skills:evaluate` and its workflow make its record, and the `Dockerfile`
copies each module's directory (`src/lib/modules/agent-skills.ts`).

- **The name says whose it is.** `pm-…` is PM's and lives in PM's directory; a skill
  named for no module is the product's. One in the wrong directory is a load error,
  so no two directories can ship one name.
- **Only where the module is held.** Elsewhere the skill is on no list and in no
  picker, a profile version that names it is refused when saved and when approved
  (`SKILL_UNKNOWN`), and a run that would mount it is refused
  (`SKILL_NOT_MOUNTABLE`); each says that the module is not held. A run holds the
  modules of its workspace only when a person or a key started it, as with the
  modules' tools, so one that an automation rule started mounts none.
- **Named by a profile, not by a workflow.** A registered workflow runs in every
  workspace, so it can declare no module's skill.
- **Its name is taken.** No new tenant skill may have it, whichever modules the
  workspace holds. A tenant skill that had the name before the module shipped its own
  goes on mounting; one run cannot mount both.
- **First the reader, then the user.** A container that does not have a skill yet
  refuses a run that names it. That is safe, and it is seen for as long as two
  releases run side by side.

### A question is a document of the same kind

The fixed text of a question a module may put to a model stands in the module's
directory too, as a document with `output: answer` and no `tools`. The loader, the
scan, the hash, the evaluation, its workflow and the gate are the same. It is not a
skill: no list or picker shows it, no profile may name it, no run can mount it, and no
tenant skill may take its name. [module-questions.md](module-questions.md) says how one
is added.

### A proposing tool behind a skill

A module's proposal action may name the skill its tool stands behind (`behindSkill`,
`src/lib/modules/agent-proposal-types.ts`, and the same in
`src/lib/agentic/module-proposal-catalogue.ts`). While that skill's record does not
pass, the tool is on no list, in no template, granted to no agent, offered by no
engine and unknown at `/api/mcp`; a run whose agent was granted it earlier records
`SKILL_NOT_EVALUATED`. Committing the passing record opens it, and changing the
skill's text closes it again until there is a new one. The gate is of the tool, not
of the run: an open tool may also be used by an agent that does not mount the skill,
as an agent at `/api/mcp` never does.

`offered: false` on the same action is the other way to keep a tool closed, and each
closes by itself: that one waits for a release, whatever the record says, and this one
for evidence. The skill lists the tool in `metadata.tools`, and
`tests/unit/agentic/module-skills.test.ts` holds that it is shipped, is its own
module's and does.

### A module's other texts

A module has more texts that a model reads and trusts than its skills: the agent
templates of the builder, what the assistant is told about the module, what an agent
is told that was handed a piece of its work. They are held to the same sets, records,
recorder and gate (`src/lib/modules/model-texts.ts`). Only the place differs:
`src/lib/modules/<module>/texts/<module>-<name>/` holds the set and the record, and the
text stays where it is used. A template's name there is
`<module>-agent-<its name in kebab case>`.

- **Asked as in the product.** Each text stands in the system prompt or message that
  the product builds round it, on the model and at the effort its runs use
  (`scripts/module-text-evaluation.ts`). A case gives the model what its tools
  would have returned, so it measures what the text makes of them and not which tool
  is called.
- **What closes.** A template without a passing record is left out of the builder. The
  assistant's rules and the text of a handed-over run are never closed while people
  work; a pull request that leaves one of them without a passing record fails instead.
- **What waits in the open.** `TEXTS_WAITING_FOR_A_RECORD` names each text that was in
  use before this gate, with what it waits for. The list only gets shorter: a text
  leaves it in the pull request that commits its record, and a new text is never put
  on it.
- **Between two recordings.** `tests/unit/agentic/module-text-evaluation.test.ts` fails
  when a text no longer has the hash of its set, and when a record was made on another
  model than the one the text or a module's skill runs on today. So a changed word or
  model is caught in the pull request that changes it, and no schedule asks these
  texts again.

To record them: Actions → "Skill evaluation records" → Run workflow, with `text` set to
`all` or to one name; or `npm run skills:evaluate -- --texts`. Commit each record and
take its text off the list in the same pull request.

## Who may author skills

Repository skills are reviewed in the repository, and the repository corpus is
Inflect-original guidance. Third-party methodology, such as a managed-service
provider's, enters only as skills a tenant authors under its own licence, behind
the same rules (step
4c, #3680).

## Tenant-authored skills

A tenant authors a skill on the Skills tab of an agent's page, in the workspace
section. The repository section stays read-only. The models are
`TenantSkill` (the name) and `TenantSkillVersion` (everything that reaches a
model); the only writer is `src/app-layer/usecases/tenant-skills.ts`; the mount
gate is `src/lib/agentic/flue/skills/tenant-skill.ts`.

### Who may author and approve

Two keys, split by #3778 (owner decision, 2026-10-19):

- **`admin.agent_skill_author`** creates a skill, creates a version (an edit),
  attaches its evaluation record and submits it for review.
- **`admin.agent_skill_review`** approves, rejects and retires.
- **Reading** one skill and its versions takes either key.

OWNER, ADMIN and `AI_ADMIN` hold both, and no API key holds either: `*`
subtracts both and no scope maps to them. A custom role may carry the authoring
half alone, which is how a provider who writes a tenant's skills is kept from
approving them. A custom role stored before the split takes the authoring half
from its own review key. The four-eyes rule is also a person, whoever holds both
keys: the approver of a version is never its author. The usecase refuses it
(`SELF_APPROVAL`), a CHECK makes it unrepresentable, and an API-key caller never
approves (`APPROVER_NOT_A_PERSON`).

### The lifecycle

A version moves one way, and a trigger holds it:

| Status | Reached by | Means |
|---|---|---|
| `DRAFT` | creating a skill, or editing one | Its text is fixed. It mounts nothing. Its evaluation record may be attached, once. |
| `IN_REVIEW` | submitting a draft that carries a passing record | Waiting for a person other than its author. It mounts nothing. |
| `APPROVED` | an approval naming the version's content hash | In service: runs of the workflows it names mount it. |
| `RETIRED` | rejection (`REJECTED`), a newer version (`SUPERSEDED`), or withdrawal (`WITHDRAWN`) | Terminal. It mounts nothing. |

**An edit is a new version.** A version's text and metadata never change after
it is inserted. Editing a skill creates version N+1 at `DRAFT` and retires any
open (`DRAFT` or `IN_REVIEW`) version as superseded. The version in service
keeps serving until N+1 is approved; the approval then retires it as superseded
in the same transaction. A skill has at most one version in service and at most
one open version (partial unique indexes).

### The text

Every field is sanitised (`sanitizePlainText`) at the write seam, then held to
the loader's own rules and scanned by `scanSkillText`, through the same
`validateSkillFields` a repository document goes through. The scan runs at save
as feedback: refused text is refused by rule id and never stored. It runs again
at every mount as the gate, because a deploy can tighten a rule. The
instructions and the evaluation record are encrypted at rest. A version the scan
refuses is listed by rule id; its text is never returned.

An approved version answers to the rules of the build that mounts it, not of the
build that approved it. When a build knows a tool the version names and does not
declare, `run_code` and `recall_memory` included, the version is refused with
`skill.undeclared_tool`: each run that mounts it fails closed, and a profile
naming it is refused at save and at approval. The approved text is frozen, so the
way back is a new version that lists the tool in its tools, with its own
evaluation record and approval.

A tenant skill's licence and source are required. Its name is an Agent Skills
identifier, unique in the tenant, and never the name of a repository skill: the
runtime mounts a name once, and a delegated specialist narrows its parent's
skills by name. A version names the workflows it mounts on, and the approval
covers that list. Only workflows that run on the Flue engine can be named,
because a static run mounts no skill.

### The evaluation record

The record is the repository's own format, `SkillEvaluationRecordSchema`: the
evaluation set, tied to the skill's name, the version number and the content
hash of the version's stored instructions, plus a named model revision's answers
and the time they were given. The product shows each version's content hash so
the set can name it.

The author attaches the record to the draft. It is checked by
`checkEvaluationRecord`, the function the repository gate calls, with its pass
rates recomputed from the raw answers, and it is stored only if it passes. A
record that carries a rate is refused as malformed. Submission and approval
recompute it again, and so does every mount.

The product does not run the model that answers the set (owner decision,
2026-10-18): running it would send tenant text to a model outside a run and
spend the tenant's tokens. The review shows who attached the record, which model
revision answered it and the recomputed rates, and the reviewer decides whether
to rely on it.

### The mount gate

A tenant version mounts only when all of these hold. Each failure fails the run
closed, before its row is written, with a named refusal:

| Refusal | Meaning |
|---|---|
| `NOT_APPROVED` | The version is not in service. |
| `SELF_APPROVED` | Its approver is its author. |
| `PIN_MISMATCH` | Its decrypted instructions no longer hash to the hash its approval pinned. The encrypted column stays writable by the DEK rotation sweep, so the database freezes it against `app_user` only; this check covers every other writer. |
| text scan rule ids | The load-time scan refuses its text. |
| `NO_RECORD` and the evaluation refusals | Its record, recomputed from the raw answers, does not pass. |

The mount reads only the run's own tenant's rows, under row-level security and
a `tenantId` filter. Approval runs the whole gate as if the version were already
approved, and refuses a version that would put any workflow it names over the
catalogue budget (`CATALOGUE_OVER_BUDGET`), counting that workflow's repository
skills and the tenant's other skills in service on it.
