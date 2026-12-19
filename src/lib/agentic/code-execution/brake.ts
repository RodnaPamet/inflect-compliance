/**
 * THE BRAKE ON AGENT CODE EXECUTION (`docs/agent-code-execution-design.md`,
 * "Who may use it: four keys and a brake", item 5).
 *
 * A plain `false`, in a module that imports nothing. While it is false the
 * `run_code` tool's arm refuses every call by name (`CODE_EXECUTION_OFF`)
 * before it stages, claims, starts or creates anything.
 *
 * Setting it `true` is Step 6, in a commit of its own, so that reverting that
 * commit is the rollback. Never an environment variable, a template or a
 * tenant setting, and nothing in `src/` writes it
 * (`tests/guards/code-execution-brake.test.ts`). Tests reach `true` only
 * through a `jest.mock` of this leaf module.
 *
 * @module lib/agentic/code-execution/brake
 */
export const CODE_EXECUTION_ACTIVE = false;
