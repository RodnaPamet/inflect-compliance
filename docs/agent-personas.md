inflect · agentic · agent personas · design v1 · 2026-12-21

# Agent personas — starting points for an agent profile

> **Status: living design** — the owner approved a persona library on
> 2026-12-21: eight starting points for an agent profile, written by Inflect,
> on the IIA Three Lines model and the area of work. The **Current state**
> section is true today; the **Roadmap** section is the plan, one pull request
> per step, and Step 1 is built. This document is the source of truth for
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
It is pure and client-safe, so the picker can import it.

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
- **A change raises the persona's `version`**, because Step 2 records it.

The names claim no assurance and no statutory role: under the AI Act,
oversight is a person's (Art 26). No persona text is copied from another
project, and no standard's control text is reproduced.

## Roadmap (future direction)

1. **Catalogue and guards.** Built.
2. **Source mark.** `personaKey`, `personaVersion` and a content hash on
   `AgentProfileVersion`, frozen with the version; "edited from the persona" is
   derived by comparing the hash.
3. **Adoption.** "Start from a persona" under `admin.agent_registry`: creates a
   profile and its first version through the register's own usecases, lists the
   tools the agent is not granted, and fills an empty AI system purpose.
4. **Picker.** On the Behaviour tab, in English and Bulgarian, at 360 px.
5. **Evaluation, red team, brake.** An evaluation set per persona run as Test
   runs, a red team planting orders in each persona's input, and
   `AGENT_PERSONAS_ACTIVE`, which withdraws the picker and the route.
