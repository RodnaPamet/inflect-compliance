/**
 * WHETHER A KILL ACTUALLY DELETES THE AGENT'S SANDBOXES (#6207).
 *
 * A LEAF MODULE, on purpose, as `managed-agents/hosted-activation.ts` is for
 * `HOSTED_MANAGED_AGENTS_ACTIVE`: it imports nothing, so the kill switch and a
 * guard can both ask "does a kill delete?" without loading a transport, the
 * environment module or the gateway contract.
 *
 * ═══ WHAT FLIPPING IT DOES ═══
 *
 * `sweepOpenSandboxLeases` takes its deleter as an optional injection and
 * deletes nothing without one. While this was false, the kill switch's sandbox
 * arm enumerated the leases of a killed agent, deleted nothing, and recorded
 * that honestly as `transport-absent` WITH the count it would have reached.
 *
 * Setting it `true` makes a kill delete real compute in a customer's own
 * gateway, on a path that has never run in production. That is why it is a
 * source constant and not configuration: a tenant setting, an environment
 * variable or an admin toggle would let the first real deletion happen without
 * anybody reviewing a diff.
 *
 * ═══ WHY IT WAS OFF, AND WHY IT IS ON ═══
 *
 * Until #6207 the lease stored only the gateway's sandbox ID, and #6204 measured
 * that the gateway resolves only the NAME: a deleter wired to the id would have
 * no-opped on every lease, answered ALREADY_ABSENT and left every container
 * running — while the sweep reported it had stopped the agent's sandboxes. So
 * the addressing was fixed, the wiring written, and the flip left to the owner.
 *
 * ON since owner decision D-CX-5 (2026-12-20, agent code execution Step 6,
 * `docs/agent-code-execution-design.md`): a code run's sandbox that survived a
 * kill would break the rule that a kill reaches every engine. Setting it back to
 * false, in a commit of its own, is the rollback; the kill switch then counts
 * the sandboxes it would have reached and deletes none.
 *
 * `tests/guards/kill-deletes-sandboxes-gate.test.ts` fails if any file under
 * `src/` writes it, so it cannot be flipped by accident or made configurable
 * without that guard going red.
 */
export const KILL_DELETES_SANDBOXES_ACTIVE = true;
