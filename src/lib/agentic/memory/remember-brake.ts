/**
 * THE BRAKE on remember (agent memory, Step 6; `docs/agent-memory-design.md`).
 *
 * A plain constant in a module that imports nothing, so setting it is a reviewed
 * one-line diff and nothing at run time can move it. While it is false, a run
 * that would remember skips the pass (`BRAKE`) and settles exactly as it would
 * have: nothing is extracted, sent or written. Every reader of memories keeps
 * reading.
 *
 * Released in a commit of its own (2026-12-21), so reverting that commit is the
 * rollback.
 */
export const AGENT_MEMORY_REMEMBER_ACTIVE: boolean = true;
