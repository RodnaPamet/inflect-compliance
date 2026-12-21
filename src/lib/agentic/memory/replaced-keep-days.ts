/**
 * How long a workspace keeps a memory that a newer one REPLACED before the
 * daily sweep deletes it (agent memory, Step 8; owner decision D-MEM-10,
 * 2026-12-21).
 *
 * The choices an OWNER has on Admin -> AI features -> Memory. 0 is the default
 * and keeps nothing: the next daily sweep deletes the replaced memory. Recall
 * never returns a replaced memory, whatever this says, so a longer period only
 * keeps a recent history for the memory page.
 *
 * Client-safe: no imports. Held equal to the CHECK
 * `TenantSecuritySettings_agent_memory_replaced_keep_days` by a unit test that
 * reads the migration.
 */
export const AGENT_MEMORY_REPLACED_KEEP_DAYS = [0, 7, 30, 90] as const;

export type AgentMemoryReplacedKeepDays = (typeof AGENT_MEMORY_REPLACED_KEEP_DAYS)[number];

/** The value a workspace with no settings row reads, equal to the column default. */
export const DEFAULT_AGENT_MEMORY_REPLACED_KEEP_DAYS: AgentMemoryReplacedKeepDays = 0;

export function isAgentMemoryReplacedKeepDays(value: unknown): value is AgentMemoryReplacedKeepDays {
    return typeof value === 'number' && (AGENT_MEMORY_REPLACED_KEEP_DAYS as readonly number[]).includes(value);
}

/**
 * A stored value read back. Anything off the list reads as 0, the side that
 * keeps nothing: a value nobody could have set must not keep data longer.
 */
export function readAgentMemoryReplacedKeepDays(value: unknown): AgentMemoryReplacedKeepDays {
    return isAgentMemoryReplacedKeepDays(value) ? value : DEFAULT_AGENT_MEMORY_REPLACED_KEEP_DAYS;
}
