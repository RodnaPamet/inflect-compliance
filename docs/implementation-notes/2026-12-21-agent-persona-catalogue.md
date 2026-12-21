# 2026-12-21 — Agent persona catalogue (agent personas, Step 1)

## Design

The 2026-09 persona roadmap was re-baselined against main on 2026-12-21. Agent
profiles, the Tool Runner, Managed Agents and agent memory had shipped since,
and together they already do the planned enforcement gate, the per-run pin, the
read-only workflow and the Flue cost controls. A persona is therefore a
template for a profile version, not a new authority layer, and five steps
remain (`docs/agent-personas.md`).

Step 1 is the catalogue: `src/lib/agentic/personas/` holds eight personas on
the Three Lines model, typed against Inflect's read and propose tool tuples and
`recall_memory`. `personaProfileInput` turns a persona into the save's own
input, so the test holds each persona to the save's pure check.

## Files

| File | Role |
| --- | --- |
| `src/lib/agentic/personas/types.ts` | Persona type, lines, domains, tool union |
| `src/lib/agentic/personas/index.ts` | `AGENT_PERSONAS`, lookup, output kind, line check, profile input |
| `tests/unit/agent-personas.test.ts` | Every persona is a version the save accepts and keeps to its line |
| `docs/agent-personas.md` | Living design: decisions D1–D4, current state, roadmap |

## Decisions

- **Third line: no propose, inside the auditor's remit, no memory.** The remit
  admits `propose_finding`, but the third-line persona gathers and does not
  raise; memory is off so one audit's reading does not carry into the next.
- **The remit is passed into `personaLineViolations`**, not imported: the
  audit procedure library imports server code, and the catalogue must stay
  client-safe for the picker.
- **The disclosure is in the text, not a runtime wrapper** (D4). Every persona
  ends with the same three sentences, held verbatim by the test.
- **No persona names a module or external tool**, so one catalogue serves every
  workspace; the builder's module templates stay where they are (D1).
- **Text that the injection guard reads as answer steering is reworded, never
  allowlisted.** "Never name a person in an answer or a proposal" tripped
  `inj.answer_steering.option_directive`; the persona says it another way.
