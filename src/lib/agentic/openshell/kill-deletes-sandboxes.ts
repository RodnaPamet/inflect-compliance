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
 * `sweepOpenSandboxLeases` has always taken its deleter as an optional
 * injection, and its own docblock says so: "Absent in production today. Without
 * one, nothing is deleted." So the kill switch's sandbox arm enumerates the
 * leases of a killed agent and deletes nothing, and records that honestly as
 * `transport-absent` WITH the count it would have reached.
 *
 * Setting this `true` makes a kill delete real compute in a customer's own
 * gateway, on a path that has never run in production. That is why it is a
 * source constant and not configuration: a tenant setting, an environment
 * variable or an admin toggle would let the first real deletion happen without
 * anybody reviewing a diff.
 *
 * ═══ WHY IT IS OFF AND WHAT IT WAITS ON ═══
 *
 * Until #6207 the lease stored only the gateway's sandbox ID, and #6204 measured
 * that the gateway resolves only the NAME: a deleter wired to the id would have
 * no-opped on every lease, answered ALREADY_ABSENT and left every container
 * running — while the sweep reported it had stopped the agent's sandboxes. That
 * is the same false assurance #6204 found in the kill drill, and it is the
 * reason this is built now and left off: the addressing is fixed, the wiring is
 * written, and whether a kill may destroy compute is an owner decision rather
 * than a consequence of fixing a column.
 *
 * Flipping it is a reviewed one-line diff, in a commit of its own, naming the
 * decision that authorised it. `tests/guards/kill-deletes-sandboxes-off.test.ts`
 * fails if any file under `src/` writes it, so it cannot be flipped by accident
 * or made configurable without that guard going red.
 */
export const KILL_DELETES_SANDBOXES_ACTIVE = false;
