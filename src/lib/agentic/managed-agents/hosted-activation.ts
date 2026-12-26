/**
 * WHETHER INFLECT'S OWN ANTHROPIC ORGANISATION MAY HOST MANAGED AGENTS RUNS
 * (Step 6b of `docs/claude-managed-agents-design.md`, shape MA-C1).
 *
 * A LEAF MODULE, on purpose, as `lib/legacy-access/adjudication-mode.ts` is for
 * `TYPESAFE_SUBPROCESSOR_ACTIVE`: it imports nothing, so the settings page, the
 * engine setting and the clean-up can ask "is hosting active?" without loading
 * the engine, the SDK or the environment module.
 *
 * Hosting is a SUB-PROCESSOR CHANGE (Anthropic (g) in `docs/sub-processors.md`):
 * every opted-in tenant's instructions and read-tool output would be stored, in
 * the US and without Zero Data Retention, by Inflect's own sub-processor. Under
 * `docs/sub-processor-change-policy.md` no tenant's data may reach that
 * processing until 30 days after customers were notified (the Step 6a notice
 * went out on 2026-11-24; its window closes on 2026-12-24) and no objection is
 * sustained. That window has closed (Step 6c, below).
 */

/**
 * `true` since Step 6c: the sub-processor activation of Anthropic (g). The
 * Step 6a notice (#5842) was issued on 2026-11-24, its 30-day objection window
 * closed on 2026-12-24, and the owner confirmed on 2026-12-26 that no objection
 * was sustained. It was set in a commit of its own, and setting it back to
 * `false`, in a commit of its own, is the rollback. It is never an environment
 * variable or a tenant setting, because neither is a reviewed decision about
 * the deployment's DPA.
 *
 * True does not by itself send anything to Inflect's organisation:
 * `inflectHostedWorkspace` (`./workspace.ts`) still needs the deployment's
 * workspace id and key, and every hosted run still needs its workspace's OWNER
 * opt-in, a residency that is not `LOCAL_ONLY` and the plan's entitlement.
 * While it is false, that function returns before it reads Inflect's workspace
 * id or key, so no input resolves the hosted workspace and no client is ever
 * built with Inflect's key. `tests/guards/hosted-managed-agents-activation.test.ts`
 * reads that function's source for the order.
 *
 * Tests reach either branch only through `jest.mock` of THIS module (a module
 * seam): production has no `jest`, and nothing in `src/` writes it.
 */
export const HOSTED_MANAGED_AGENTS_ACTIVE = true;
