/**
 * THE BRAKE ON AGENT CODE EXECUTION (`docs/agent-code-execution-design.md`,
 * "Who may use it: four keys and a brake", item 5).
 *
 * A plain boolean, in a module that imports nothing. While it is false the
 * `run_code` tool's arm refuses every call by name (`CODE_EXECUTION_OFF`)
 * before it stages, claims, starts or creates anything.
 *
 * Released in Step 6 (2026-12-20), in a commit of its own, once a kill deletes
 * a code run's sandbox (D-CX-5) and the plans that include the capability were
 * named (D-CX-7). Reverting that commit is the rollback: every call is refused
 * again, and grants, profile versions and the switch are kept. Never an
 * environment variable, a template or a tenant setting, and nothing in `src/`
 * writes it (`tests/guards/code-execution-brake.test.ts`). Tests that need the
 * other value reach it only through a `jest.mock` of this leaf module.
 *
 * @module lib/agentic/code-execution/brake
 */
export const CODE_EXECUTION_ACTIVE = true;
