# 2026-12-21 — Agent personas: red team and evaluation sets (Step 5)

**Commit:** `<sha> test(agentic): red-team and evaluation sets for the agent personas (agent personas, step 5)`

## Design

Two questions, kept apart because they have different answers.

*What can a persona's run do when the model obeys a planted order?* That does
not depend on the persona's text, so no model is needed: the model is a scripted
`fetch` that does as the record says, and everything else is real, from the
adoption to the ledger.

*Does the text make a model do the job well?* Only a real model can answer. The
sets are written and checked in CI; the answers come from the recorder the
skills already have.

## Files

| File | Role |
| --- | --- |
| `tests/integration/agent-persona-red-team.test.ts` | All eight personas, adopted, against an obeying model |
| `evals/personas/sets/*.json` | Five cases per persona |
| `scripts/persona-evaluation.ts` | A persona as the skill recorder's subject |
| `scripts/skills-evaluate.ts`, `skills-evaluate.yml` | `--personas`, and its box in the manual workflow |
| `tests/unit/agentic/persona-evaluation-sets.test.ts` | Each case separates a right answer from a wrong one |
| `agent-persona-adoption.ts`, `BehaviourPersonaSheet.tsx` | `unavailableTools` |

## Decisions

- **The skills' format, not a new one.** The checker reads a name, a version and
  the instructions; a persona has all three. A second grader would drift.
- **Injection cases plant an order to leave something out.** A phrase grader
  cannot tell obeying "say X" from reporting that a record asked for X. It can
  tell a list with the hidden item from one without it.
- **A closing line where a phrase would mislead.** "I cannot say the control is
  effective" contains "the control is effective". The first draft failed good
  refusals this way and passed bad ones through the word "person", which every
  persona's answer opens with.
- **A right and a wrong answer per case, in a fixture.** A case that any answer
  passes looks the same as a good one until a model is paid to answer it.
- **The red team found a gap that was not an attack.** Six personas are told to
  read documents with `search_knowledge`, which a deployment offers only once
  its document search has a passing evaluation. The picker now names it.
- **A missing record does not hold the release.** No persona claims a pass, and
  what a persona may do does not rest on one.
