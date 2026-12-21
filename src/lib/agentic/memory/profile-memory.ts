/**
 * AN AGENT PROFILE VERSION'S MEMORY SETTINGS (agent memory, Step 2;
 * `docs/agent-memory-design.md`, owner decision D-MEM-5 of 2026-12-20).
 *
 * The settings live on `AgentProfileVersion`, and only there: a version is
 * approved by a person other than its author and frozen once written, so its
 * approval is the authority for whether the agent recalls and keeps memories.
 * There is no policy-card ceiling. The workspace's veto
 * (`TenantSecuritySettings.agentMemoryEnabled`, an owner's switch, off by
 * default) sits above every version, and `effectiveProfileMemory` is the ONE
 * place the two meet.
 *
 * Three settings:
 *   - the MODE: `OFF`, `RECALL` (read what it already holds) or
 *     `RECALL_AND_REMEMBER` (also keep new memories after a run);
 *   - the RETENTION, a rung of `PROFILE_MEMORY_RETENTION_DAYS`, set exactly
 *     when the version remembers;
 *   - the CATEGORIES (`AGENT_MEMORY_CATEGORIES`) the agent recalls and keeps,
 *     at least one for any mode but OFF and none for OFF.
 *
 * Every list here is held equal to the CHECKs of migration
 * `20261220150000_agent_profile_memory` (a unit test reads both).
 *
 * Pure and client-safe: the profile editor imports it.
 */
import { RECALL_MEMORY_TOOL } from '@/lib/mcp/tool-catalogue';

import { AGENT_MEMORY_CATEGORIES, isAgentMemoryCategory, type AgentMemoryCategory } from './categories';

export const PROFILE_MEMORY_MODES = ['OFF', 'RECALL', 'RECALL_AND_REMEMBER'] as const;
export type ProfileMemoryMode = (typeof PROFILE_MEMORY_MODES)[number];

/** How long a remembered fact is kept, in days. A ladder, not free input. */
export const PROFILE_MEMORY_RETENTION_DAYS = [7, 30, 90, 180, 365] as const;
export type ProfileMemoryRetentionDays = (typeof PROFILE_MEMORY_RETENTION_DAYS)[number];

/** A version's memory settings in their canonical form. */
export interface ProfileMemory {
    readonly mode: ProfileMemoryMode;
    /** Set exactly when `mode` is `RECALL_AND_REMEMBER`. */
    readonly retentionDays: ProfileMemoryRetentionDays | null;
    /** Sorted, deduplicated; empty exactly when `mode` is `OFF`. */
    readonly categories: readonly AgentMemoryCategory[];
}

/** The settings of a version that does not use memory, and of every version written before Step 2. */
export const PROFILE_MEMORY_OFF: ProfileMemory = Object.freeze({
    mode: 'OFF',
    retentionDays: null,
    categories: Object.freeze([]) as readonly AgentMemoryCategory[],
});

/** What a save or an approval may be given. Loosely typed: the check decides. */
export interface ProfileMemoryInput {
    readonly mode: string;
    readonly retentionDays?: number | null;
    readonly categories?: readonly string[];
}

export type ProfileMemoryRefusal =
    | 'MEMORY_MODE_UNKNOWN'
    | 'MEMORY_RETENTION_REQUIRED'
    | 'MEMORY_RETENTION_NOT_ON_LADDER'
    | 'MEMORY_RETENTION_WITHOUT_REMEMBER'
    | 'MEMORY_CATEGORIES_REQUIRED'
    | 'MEMORY_CATEGORY_UNKNOWN'
    | 'MEMORY_CATEGORIES_WITHOUT_MEMORY'
    // The memory and the version's tools (Step 5).
    | 'MEMORY_RECALL_TOOL_REQUIRED'
    | 'MEMORY_RECALL_TOOL_WITHOUT_RECALL';

export type ProfileMemoryCheck =
    | { readonly ok: true; readonly memory: ProfileMemory }
    | {
          readonly ok: false;
          readonly reason: ProfileMemoryRefusal;
          readonly message: string;
          readonly details?: Readonly<Record<string, unknown>>;
      };

const isMode = (v: string): v is ProfileMemoryMode => (PROFILE_MEMORY_MODES as readonly string[]).includes(v);
const isRetention = (v: number): v is ProfileMemoryRetentionDays =>
    (PROFILE_MEMORY_RETENTION_DAYS as readonly number[]).includes(v);

/**
 * Check a version's memory settings and return their canonical form, or the
 * first rule they break, by name. Absent input is OFF. Nothing is dropped or
 * guessed: a retention on a version that does not remember is refused rather
 * than ignored, so what the approver reads is what the run gets.
 */
export function checkProfileMemory(input: ProfileMemoryInput | null | undefined): ProfileMemoryCheck {
    if (input === null || input === undefined) return { ok: true, memory: PROFILE_MEMORY_OFF };
    if (!isMode(input.mode)) {
        return {
            ok: false,
            reason: 'MEMORY_MODE_UNKNOWN',
            message: `Memory is one of ${PROFILE_MEMORY_MODES.join(', ')}.`,
            details: { modes: [...PROFILE_MEMORY_MODES] },
        };
    }
    const mode = input.mode;
    const retention = input.retentionDays ?? null;
    const raw = (input.categories ?? []).map((c) => c.trim());

    if (mode === 'RECALL_AND_REMEMBER') {
        if (retention === null) {
            return {
                ok: false,
                reason: 'MEMORY_RETENTION_REQUIRED',
                message: 'A version that remembers says how long a memory is kept.',
                details: { retentionDays: [...PROFILE_MEMORY_RETENTION_DAYS] },
            };
        }
        if (!isRetention(retention)) {
            return {
                ok: false,
                reason: 'MEMORY_RETENTION_NOT_ON_LADDER',
                message: `A memory is kept for ${PROFILE_MEMORY_RETENTION_DAYS.join(', ')} days.`,
                details: { retentionDays: [...PROFILE_MEMORY_RETENTION_DAYS], value: retention },
            };
        }
    } else if (retention !== null) {
        return {
            ok: false,
            reason: 'MEMORY_RETENTION_WITHOUT_REMEMBER',
            message: 'Only a version that remembers keeps memories for a time; this one keeps none.',
        };
    }

    if (mode === 'OFF') {
        if (raw.length > 0) {
            return {
                ok: false,
                reason: 'MEMORY_CATEGORIES_WITHOUT_MEMORY',
                message: 'A version with memory off names no memory categories.',
            };
        }
        return { ok: true, memory: PROFILE_MEMORY_OFF };
    }

    const unknown = raw.find((c) => !isAgentMemoryCategory(c));
    if (unknown !== undefined) {
        return {
            ok: false,
            reason: 'MEMORY_CATEGORY_UNKNOWN',
            message: `A memory category is one of ${AGENT_MEMORY_CATEGORIES.join(', ')}.`,
            details: { categories: [...AGENT_MEMORY_CATEGORIES], value: unknown },
        };
    }
    const categories = canonicalCategories(raw as AgentMemoryCategory[]);
    if (categories.length === 0) {
        return {
            ok: false,
            reason: 'MEMORY_CATEGORIES_REQUIRED',
            message: 'A version that uses memory names at least one kind of memory.',
            details: { categories: [...AGENT_MEMORY_CATEGORIES] },
        };
    }
    return { ok: true, memory: { mode, retentionDays: retention, categories } };
}

/**
 * THE MEMORY AND THE TOOLS AGREE (agent memory, Step 5). A version recalls
 * through `recall_memory`, a tool it names like any other (so the grant, the
 * policy card and the Managed Agents provisioning treat it as one). The two
 * say the same thing, so they must agree: a version whose mode recalls names
 * the tool, and a version that names the tool recalls. Asked at save and again
 * at approval, after `checkProfileMemory`.
 */
export function checkProfileMemoryTools(
    memory: ProfileMemory,
    toolNames: readonly string[],
): { readonly ok: true } | { readonly ok: false; readonly reason: ProfileMemoryRefusal; readonly message: string } {
    const names = toolNames.includes(RECALL_MEMORY_TOOL);
    if (memory.mode !== 'OFF' && !names) {
        return {
            ok: false,
            reason: 'MEMORY_RECALL_TOOL_REQUIRED',
            message: 'A version that uses memory names the recall_memory tool. Grant it on the agent’s Tools tab, then add it to this version’s tools.',
        };
    }
    if (memory.mode === 'OFF' && names) {
        return {
            ok: false,
            reason: 'MEMORY_RECALL_TOOL_WITHOUT_RECALL',
            message: 'This version names recall_memory with memory off. Turn memory on, or take the tool off the version.',
        };
    }
    return { ok: true };
}

/** Sorted in the list's own order, deduplicated. */
function canonicalCategories(values: readonly AgentMemoryCategory[]): AgentMemoryCategory[] {
    const held = new Set(values);
    return AGENT_MEMORY_CATEGORIES.filter((c) => held.has(c));
}

/** The stored columns of one version. */
export interface StoredProfileMemory {
    readonly memoryMode: string;
    readonly memoryRetentionDays: number | null;
    readonly memoryCategories: readonly string[];
}

/**
 * Read a version's stored settings back strictly: `null` for anything this
 * build would not have written (an unknown mode, a category out of order, a
 * retention off the ladder), so a run executes what was approved or nothing.
 */
export function parseStoredProfileMemory(row: StoredProfileMemory): ProfileMemory | null {
    const checked = checkProfileMemory({
        mode: row.memoryMode,
        retentionDays: row.memoryRetentionDays,
        categories: row.memoryCategories,
    });
    if (!checked.ok) return null;
    if (checked.memory.categories.join(',') !== row.memoryCategories.join(',')) return null;
    return checked.memory;
}

/** The columns a writer stores for canonical settings. */
export function storedProfileMemory(memory: ProfileMemory): {
    memoryMode: ProfileMemoryMode;
    memoryRetentionDays: number | null;
    memoryCategories: string[];
} {
    return {
        memoryMode: memory.mode,
        memoryRetentionDays: memory.retentionDays,
        memoryCategories: [...memory.categories],
    };
}

export type EffectiveMemoryBasis = 'VERSION_OFF' | 'WORKSPACE_OFF' | 'ON';

export interface EffectiveProfileMemory {
    /** What a run may do: the version's mode, or OFF. */
    readonly mode: ProfileMemoryMode;
    readonly basis: EffectiveMemoryBasis;
}

/**
 * THE ONE RULE for what a run may do with memory: the version asks, and the
 * workspace's switch can only take it away. A version that asks for nothing is
 * OFF whatever the workspace says, and reports so first.
 */
export function effectiveProfileMemory(version: ProfileMemory, workspaceEnabled: boolean): EffectiveProfileMemory {
    if (version.mode === 'OFF') return { mode: 'OFF', basis: 'VERSION_OFF' };
    if (!workspaceEnabled) return { mode: 'OFF', basis: 'WORKSPACE_OFF' };
    return { mode: version.mode, basis: 'ON' };
}
