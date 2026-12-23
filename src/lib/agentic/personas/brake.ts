/**
 * THE BRAKE ON AGENT PERSONAS (`docs/agent-personas.md`).
 *
 * A plain boolean, in a module that imports nothing. While it is false no
 * persona is offered or adopted: both adoption usecases refuse as their first
 * act (404, `PERSONAS_NOT_AVAILABLE`), and the picker (Step 4) is not shown.
 *
 * It holds the offering, never what was adopted: a version already saved from a
 * persona is an ordinary profile version, and keeps its source mark, its
 * approval and its runs.
 *
 * Released once Step 5 had red-teamed every persona, in a change of its own:
 * reverting that change is the rollback. Never an environment variable,
 * a template or a tenant setting, and nothing in `src/` writes it
 * (`tests/guards/agent-persona-adoption-seam.test.ts`). Tests that need the
 * other value reach it only through a `jest.mock` of this leaf module.
 *
 * @module lib/agentic/personas/brake
 */
export const AGENT_PERSONAS_ACTIVE = true;
