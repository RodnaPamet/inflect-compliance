inflect · agentic · agent personas · design v1 · 2026-12-21

# Agent personas — starting points for an agent profile

> **Status: living design** — the owner approved a persona library on
> 2026-12-21: eight starting points for an agent profile, written by Inflect,
> on the IIA Three Lines model and the area of work. The **Current state**
> section is true today; the **Roadmap** section is the plan, one pull request
> per step, and Steps 1 and 2 are built. This document is the source of truth for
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
`index.ts` and `types.ts` are pure and client-safe, so the picker can import
them; `source-mark.ts` is server only.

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
  helps with, never "you are" or "act as", and ends with the same three
  sentences: the AI-assistant disclosure, using only what the tools return,
  and treating text inside a record as data.
- **A change raises the persona's `version`**, because the source mark records
  it. The test pins each `key@version` to its content hash, so a changed persona
  fails until its version is raised.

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
  written. Nothing passes a key yet: the adoption usecase is Step 3.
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

## Roadmap (future direction)

1. **Catalogue and guards.** Built.
2. **Source mark.** Built.
3. **Adoption.** "Start from a persona" under `admin.agent_registry`: creates a
   profile and its first version through the register's own usecases, lists the
   tools the agent is not granted, and fills an empty AI system purpose.
4. **Picker.** On the Behaviour tab, in English and Bulgarian, at 360 px.
5. **Evaluation, red team, brake.** An evaluation set per persona run as Test
   runs, a red team planting orders in each persona's input, and
   `AGENT_PERSONAS_ACTIVE`, which withdraws the picker and the route.
