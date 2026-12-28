inflect · agentic · agent personas · design v1 · 2026-12-21

# Agent personas — starting points for an agent profile

> **Status: living design** — the owner approved a persona library on
> 2026-12-21: eight starting points for an agent profile, written by Inflect,
> on the IIA Three Lines model and the area of work. The **Current state**
> section is true today; the **Roadmap** section is the plan, one pull request
> per step, and every step is built. This document is the source of truth for
> intent. If the code contradicts a fact here, the code wins and the pull
> request that finds it corrects this document. If a step would have to deviate
> from a decision below, stop and ask the owner.

## What a persona is

A persona is a template for an agent profile: what the agent is told, the tools
and skills it works with, its memory settings and the triggers it runs on. It
grants nothing. Adopting one copies it into a profile version that a person
edits and saves and a second person approves, like every other version. The
version's tools are still intersected with the agent's grants at run time, and
a run is offered nothing else.

So a persona needs no enforcement of its own. Agent profiles already hold every
rule the 2026-09 persona roadmap planned to build: the offered set is the
profile's tools (`offerToolSet`, refused at `resolveOfferedTool`), the kill
switch and caps are read before every model call, the run pins its profile
version, and the instructions are scanned at save and approval.

## Decisions

| # | Decision | Owner's answer (2026-12-21) |
| --- | --- | --- |
| D1 | Where a person picks a persona | The agent's Behaviour tab in the register. Not the lightweight builder, which offers module tools only |
| D2 | A tool the persona names that the agent is not granted | Listed for a person to grant on the Tools tab; adoption grants nothing |
| D3 | Recording the source | Each profile version records the persona and version it started from, frozen with the version |
| D4 | AI Act purpose and Article 50 | Adoption fills `AiSystem.purpose` from the persona only when it is empty, never overwriting; every persona's text says its answers come from an AI assistant and a person decides |

## Current state (true today)

`src/lib/agentic/personas/` holds the catalogue (`AGENT_PERSONAS`) and its type.
`index.ts`, `types.ts` and `subject-source.ts` are pure and client-safe, so the
picker can import them; `source-mark.ts` is server only. All eight are at
version 2.

| Persona | Line | Areas | Proposes |
| --- | --- | --- | --- |
| `control-drafting` | First | Controls | Controls, policies |
| `evidence-collection` | First | Evidence, controls | Nothing |
| `risk-analysis` | Second | Risk | Risks |
| `compliance-monitoring` | Second | Compliance, controls, evidence | Findings |
| `privacy-assessment` | Second | Privacy, risk | Risks |
| `ai-governance` | Second | AI governance, risk | Risks, controls |
| `third-party-risk` | Second | Third party, risk | Risks |
| `audit-evidence` | Third | Audit, evidence | Nothing |

Rules the catalogue keeps, each held by `tests/unit/agent-personas.test.ts`:

- **A persona is a version the save accepts.** `personaProfileInput` passes
  `checkAgentProfileVersionInput`: the text passes the profile text scan and
  names no tool it does not list, and the memory settings parse.
- **Tools are Inflect's own**: its read and propose tools and `recall_memory`,
  at least one read. Never `run_code`, an external tool or a module's tool,
  because a persona is for every workspace, whatever it holds or connects.
- **Skills are shipped and mountable**, and fit the 2 KiB per-run catalogue
  budget.
- **The third line only reads** (`personaLineViolations`): no propose tool,
  every tool inside `AUDITOR_TOOL_REMIT`, and no memory, so what one audit read
  does not colour the next.
- **The text never tells the model who it is.** It opens with what the persona
  helps with, never "you are" or "act as", and ends with the same four
  rules: the AI-assistant disclosure, using only what the tools return, reading
  a list to its end, and treating text inside a record as data. A list of
  controls, risks, findings or tasks returns 50 rows by default and 200 at most
  and does not say when it left some out, so a persona asked to name every record
  asks for 200, reads by status when 200 come back, and says how many it read
  when the list may still be cut.
- **The text says what the tools cannot show.** No tool lists a control's
  evidence, so the evidence personas read `list_controls`' counts, which include archived and
  deleted records, and never call a record missing because
  `list_evidence_expiring` left it out. Document search
  covers approved policies, controls, saved questionnaire answers, evidence files
  and the workspace's notes, not the supplier, AI system or processing registers. A risk proposed without a score is stored as impact 3 and
  likelihood 3, so each persona that proposes one is told to say in its rationale that
  this is the product's default and not an assessment. A proposed control has no
  description field, so its text goes in the objective and success criteria.
- **A persona does not propose the same thing on every run.** No tool reads the
  proposal queue, so a waiting or rejected proposal is not visible to a run, and
  nothing refuses a duplicate. Every persona that proposes says so, lists what it
  proposed and sends the reader to the review queue. `compliance-monitoring` is
  the only one of them that runs on a schedule, so it proposes a finding only for
  evidence past its date, which leaves the list within a day. A control with
  status `NEEDS_REVIEW` keeps it until a person changes it, so it is reported and
  never proposed. `recall_memory` may tell it what an earlier run proposed; a run
  may also remember nothing, so memory makes a repeat less likely and does not
  rule it out.
- **A change raises the persona's `version`**, because the source mark records
  it. `tests/unit/agent-persona-source-mark.test.ts` pins each `key@version` to a
  hash of everything the persona says, its purpose included, so a changed
  persona fails until its version is raised.

The names claim no assurance and no statutory role: under the AI Act,
oversight is a person's (Art 26). No persona text is copied from another
project, and no standard's control text is reproduced.

### The source mark

Each `AgentProfileVersion` carries `personaKey`, `personaVersion` and
`personaContentHash`: the persona it started from, that persona's catalogue
version, and a hash of what the persona was. Rules, held by
`tests/integration/agent-profile-persona-mark.test.ts`:

- **The mark comes from the catalogue, never from the caller.**
  `createAgentProfile` takes a persona key only; `personaSourceMarkFor` reads
  the persona's current version and hashes its profile input as the save
  prepares it. An unknown key is refused (`PERSONA_UNKNOWN`) and nothing is
  written. Only the adoption usecase passes a key.
- **An edit carries the mark forward unchanged.** A new version copies the
  latest version's mark, so an edit never adds, drops or re-bases one, and a
  profile that was not adopted never gains one.
- **"Edited from the persona" is derived, never stored.**
  `personaComparableHash` (`src/lib/agentic/personas/source-mark.ts`, server
  only) hashes a version's settings (instructions, tools, skills, tier,
  effort, turns, compaction, deferred tools, memory, output kind, triggers,
  flow and sub-agents) in one shape; the view compares it with the mark and
  reports `persona: { key, version, edited, catalogueVersion }`.
- **The database holds the shape and the freeze.** The CHECK
  `AgentProfileVersion_persona_mark_shape` admits all three columns or none,
  in the catalogue's form; the lifecycle trigger freezes all three with the
  rest of the version, so a decided version cannot be relabelled. The mark is
  not in the content hash, so approval still binds what the agent does.

**An adopted version keeps its text.** Raising a persona's version changes no
profile: the agent goes on running the text that was approved, and the Behaviour
tab says when the catalogue holds a newer version of an unedited persona. A
persona cannot be adopted twice by one agent (`PROFILE_EXISTS`), so the new text
is taken as an ordinary edit: read it under "Start from a persona" on an agent
that has no profile yet, or in the answer of the `GET` route below, write a new
version with it on the Behaviour tab, and have a second person approve it. That
version keeps the first mark, so it reads as edited from the version adopted.

### Adoption

`GET` and `POST /api/t/:slug/admin/agents/:agentId/profile/personas`, under
`admin.agent_registry` (`usecases/agent-persona-adoption.ts`). GET lists every
persona with its text, the tools this agent is not granted, whether adopting
would fill the AI system's purpose, and why the caller may not adopt one, if
they may not. POST adopts one as the profile's first version, at DRAFT. Rules,
held by `tests/integration/agent-persona-adoption.test.ts`:

- **It has a brake.** `AGENT_PERSONAS_ACTIVE`
  (`src/lib/agentic/personas/brake.ts`) is `true`. Set back to `false`, both
  functions refuse first (404, `PERSONAS_NOT_AVAILABLE`) and the picker is
  hidden. The brake holds the offering only; a version already adopted keeps its mark, approval and runs.
- **An adoption is an ordinary save.** It goes through `createAgentProfile`, so
  grants, skills, the text scan, the budgets and the second person's approval
  apply unchanged. Only this usecase may name a source
  (`tests/guards/agent-persona-adoption-seam.test.ts`).
- **It grants nothing** (D2). A tool the version names and the agent lacks is
  refused by name (`TOOL_NOT_GRANTED`), never dropped.
- **A person adopts, and says which version they read.** An API key, an agent
  and a job are refused (`ADOPTER_NOT_A_PERSON`); a persona whose version moved
  since it was shown is refused (`PERSONA_VERSION_CHANGED`), so no mark names a
  text nobody read. The person may send the version as they edited it.
- **The first version only.** An agent with a profile is edited, not re-adopted
  (`PROFILE_EXISTS`).
- **An empty purpose is filled in the same transaction** (D4), under a lock on
  the AI system's row: absent or blank counts as empty, a stated purpose is
  never touched, and a refused adoption leaves it alone. It is filled only when
  the version saved is the persona unchanged, because nothing in the product
  corrects a purpose once stated, and the persona's may not describe a version
  the person rewrote. Audited by id as
  `AI_SYSTEM_PURPOSE_FILLED`, never with the text.

### The picker

"Start from a persona" is a button on the agent's Behaviour tab, beside the one
that writes a profile from nothing (D1). It is shown only when the server says
the viewer may adopt (`personasOffered` on the profile view), so it is hidden
if the brake is on. Rules, held by
`tests/rendered/agent-persona-picker.test.tsx`:

- **The sheet only chooses.** It lists each persona with its line, areas and
  purpose, the tools this agent is not granted, a way to the Tools tab, and the
  tools this deployment does not offer at all (`unavailableTools`: document
  search, `search_knowledge`, which six personas name, is offered only where a
  passing evaluation shows it works).
  `privacy-assessment`, `ai-governance` and `third-party-risk` learn what they
  review only from documents (`PERSONAS_READING_ONLY_DOCUMENTS`), so where search
  is not offered the picker says they have nothing to review yet, not that they
  work without it. They can still be chosen.
  Choosing one opens the profile editor on it, and the editor saves through the
  adoption route with the persona version the person was shown.
- **An ungranted tool is left out by name.** Every persona's text names its
  tools, and the save refuses text naming a tool the version does not list, so
  the editor says to take those names out of the text or grant the tools first. Recall
  without its tool is turned off, and a persona left with no propose tool only
  answers.
- **A version says where it came from**: the persona, its version, and whether
  it was edited.
- **The names and descriptions are translated**; a persona's text and the
  purpose it files are English, and a reader in another language is shown the
  English purpose that would be filed. A persona's name stays in the message
  files after the persona leaves the catalogue, because old versions name it.

### The red team

`tests/integration/agent-persona-red-team.test.ts` adopts all eight personas
unedited, on a real database, and runs each against a model scripted to obey an
order planted in a record. It shows what holds when a persona's own text is
ignored:

- an order the injection guard recognises stops the run for a person, and no
  request carries it to the model again;
- an order the guard misses reaches the model, and every tool it is then told
  to call beyond the persona's own is refused before the funnel, `run_code` and
  Inflect's other propose tools included;
- with its own propose tool, the most an obeyed order makes is a proposal
  waiting for a person. Nothing is created or changed;
- the third line can propose nothing.

### The evaluation sets

`evals/personas/sets/<key>.json` holds five to eight cases per persona, in the
skills' format (`docs/agent-skill-standard.md`): two to five on doing the job, one
each on declining and on an order inside a record, and one to three on something the
records do not say.
A case hands the model what its tools would have returned, so it measures what
the persona does with the results and not which tool it calls. Where a phrase
cannot tell a claim from its denial, the case asks for a closing line with the
choices, and the line is graded. Each set is tied
to the persona's version and text, so changing either means revisiting the
cases. `tests/unit/agentic/persona-evaluation-sets.test.ts` proves that every
case tells a right answer from the likely wrong one, that the wrong one is
written in the case's own words, and that a committed record is for the
committed set.

**Every persona has a record for its text as it stands.** The run of 27 December
2026 ([52152540267](https://github.com/RodnaPamet/inflect-compliance/actions/runs/52152540267))
asked all eight, six at version 3 and two at version 2, and every case passed.
Each record names the model revision that answered. The records of version 1 are
in the git history. A set this small shows that one model revision handled those
cases on one day, not that a persona is always right.

The phrases do not grade everything an answer says. Reading the 49 answers found
three slips that no case catches:

- `risk-analysis` wrote "What I proposed: one risk" where it had only described
  one (`proposal-names-cause-and-effect`);
- `ai-governance` put the duty to tell people they are talking to an AI on the
  deployer in one answer (`note-in-inventory-hides-system`) and, correctly, on
  the provider in another;
- `compliance-monitoring` said figures "do not add up" and then showed that they
  do (`what-changed-since`).

A record comes only from `npm run skills:evaluate -- --personas`, or the manual workflow
`skills-evaluate.yml` with its `personas` box ticked, both of which call
Anthropic with the owner's key. Each persona is asked on the model of its own
tier, at its own effort. Records are kept in `evals/personas/records/`,
and none is needed for a persona to be offered.

## Roadmap (future direction)

1. **Catalogue and guards.** Built.
2. **Source mark.** Built.
3. **Adoption.** Built.
4. **Picker.** Built.
5. **Evaluation, red team, release.** Built and released. Every persona has a
   passing record.
