/**
 * What an agent memory may be ABOUT (agent memory, `docs/agent-memory-design.md`).
 *
 * A closed list, held equal to the CHECK `AgentMemory_shape` in migration
 * `20261220130000_agent_memory` (a unit test reads both). Personal and health
 * categories are on neither: a fact about a person's private life or health is
 * not something an agent keeps between runs, whatever the run read.
 *
 * Pure and client-safe.
 */

export const AGENT_MEMORY_CATEGORIES = [
    /** A fact about the tenant's systems, records or process the run observed. */
    'FACT',
    /** How the tenant prefers work done ("evidence goes to the GRC folder"). */
    'PREFERENCE',
    /** A step or order of steps that worked. */
    'PROCEDURE',
    /** What a run concluded, for the next run to start from. */
    'OUTCOME',
] as const;

export type AgentMemoryCategory = (typeof AGENT_MEMORY_CATEGORIES)[number];

export function isAgentMemoryCategory(value: string): value is AgentMemoryCategory {
    return (AGENT_MEMORY_CATEGORIES as readonly string[]).includes(value);
}

/** What the input guard said about a fact that was written. A flagged fact is never written. */
export const AGENT_MEMORY_GUARD_VERDICTS = ['CLEAN', 'REDACTED'] as const;

export type AgentMemoryGuardVerdict = (typeof AGENT_MEMORY_GUARD_VERDICTS)[number];
