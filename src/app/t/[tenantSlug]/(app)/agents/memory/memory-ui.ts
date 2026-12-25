/**
 * The Memory page's wire shapes and pure helpers (agent memory, Step 9).
 * Client-safe: no server imports. Dates arrive as ISO strings.
 */
import type { AgentMemoryCategory } from '@/lib/agentic/memory/categories';
import type { StartingFactRefusal, StartingFactsPreview } from '@/lib/agentic/memory/starting-facts';

export const MEMORY_AGENT_STATUSES = ['DRAFT', 'ACTIVE', 'SUSPENDED', 'RETIRED'] as const;
export type MemoryAgentStatus = (typeof MEMORY_AGENT_STATUSES)[number];

/** An agent's status in words. */
export const STATUS_LABEL_KEY: Readonly<Record<string, `memory.status.${MemoryAgentStatus}`>> = {
    DRAFT: 'memory.status.DRAFT',
    ACTIVE: 'memory.status.ACTIVE',
    SUSPENDED: 'memory.status.SUSPENDED',
    RETIRED: 'memory.status.RETIRED',
};

/**
 * The most memories in use one agent holds: `AGENT_MEMORY_MAX_LIVE`, copied
 * because the repository is server code. A unit test holds the two equal.
 */
export const MEMORY_LIVE_LIMIT = 500;

export interface AgentWithMemoriesWire {
    agentId: string;
    name: string;
    status: string;
    total: number;
    live: number;
    lastRememberedAt: string | null;
}

export interface AgentMemoryWire {
    id: string;
    text: string;
    category: string;
    profileVersion: number | null;
    sourceRunId: string | null;
    /** Who added it as a starting fact; null for one a run learned. */
    addedByUserId: string | null;
    addedByName: string | null;
    addedByIsMember: boolean;
    subjectUserId: string | null;
    subjectName: string | null;
    /** False once the person has left; a member may still have no name. */
    subjectIsMember: boolean;
    supersededAt: string | null;
    expiresAt: string;
    createdAt: string;
    state: 'LIVE' | 'SUPERSEDED' | 'EXPIRED';
}

export interface AgentMemoriesWire {
    memories: AgentMemoryWire[];
    truncated: boolean;
}

/** The index rows a filter and a search keep. */
export function filterMemoryAgents(
    rows: readonly AgentWithMemoriesWire[],
    statuses: readonly string[],
    search: string,
): AgentWithMemoriesWire[] {
    const q = search.trim().toLowerCase();
    return rows.filter(
        (r) => (statuses.length === 0 || statuses.includes(r.status)) && (q === '' || r.name.toLowerCase().includes(q)),
    );
}

/** The typed confirmation for "Delete all": the agent's exact name, nothing else. */
export function wipeConfirmed(typed: string, agentName: string): boolean {
    return agentName !== '' && typed === agentName;
}

/** Whether a refused delete says the memory is already gone, which is what was asked for. */
export function memoryAlreadyGone(body: unknown): boolean {
    const error = (body as { error?: { details?: { reason?: unknown } } } | null)?.error;
    return error?.details?.reason === 'MEMORY_NOT_FOUND';
}

/** The API paths the page uses, relative to the tenant's API root. */
export function agentMemoriesPath(agentId: string, includeHistory: boolean): string {
    return `/admin/agents/${encodeURIComponent(agentId)}/memories${includeHistory ? '?history=1' : ''}`;
}
export const MEMORY_INDEX_PATH = '/admin/agents/memories';

export function startingFactsPath(agentId: string): string {
    return `${agentMemoriesPath(agentId, false)}/starting-facts`;
}

export function exportMemoriesPath(agentId: string): string {
    return `${agentMemoriesPath(agentId, false)}/export`;
}

/** The saved file's name: the agent's name in any alphabet, less what a file system refuses, and the day. */
export function memoriesFileName(agentName: string, now: Date): string {
    const name = agentName.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).trim();
    return `${name || 'agent'} - ${now.toISOString().slice(0, 10)}.csv`;
}

/** The largest text file the starting facts dialog opens. It is read in the browser and never uploaded. */
export const STARTING_FACTS_FILE_MAX_BYTES = 100 * 1024;

/** The kind a list starts with: facts when the agent's version keeps them, else its first kind. */
export function defaultFactKind(categories: readonly AgentMemoryCategory[]): AgentMemoryCategory | null {
    return categories.includes('FACT') ? 'FACT' : (categories[0] ?? null);
}

/** The new preview a refused confirm carries, or null when the refusal is another one. */
export function changedPreviewOf(status: number, body: unknown): StartingFactsPreview | null {
    const b = body as { reason?: unknown; preview?: StartingFactsPreview } | null;
    return status === 409 && b?.reason === 'STARTING_FACTS_CHANGED' && b.preview ? b.preview : null;
}

/** Why a fact cannot be added, in words. Keyed on the union, so a new reason needs a sentence. */
export const STARTING_FACT_REASON_KEY = {
    EMPTY: 'memory.startingFacts.reason.EMPTY',
    TOO_LONG: 'memory.startingFacts.reason.TOO_LONG',
    KIND_NOT_USED: 'memory.startingFacts.reason.KIND_NOT_USED',
    READS_AS_ORDER: 'memory.startingFacts.reason.READS_AS_ORDER',
    LOOKS_LIKE_ATTACK: 'memory.startingFacts.reason.LOOKS_LIKE_ATTACK',
    LOOKS_LIKE_SECRET: 'memory.startingFacts.reason.LOOKS_LIKE_SECRET', // pragma: allowlist secret (a message key)
    TEXT_WOULD_BE_LOST: 'memory.startingFacts.reason.TEXT_WOULD_BE_LOST',
    PERSONAL_NUMBER: 'memory.startingFacts.reason.PERSONAL_NUMBER',
    SEVERAL_PEOPLE: 'memory.startingFacts.reason.SEVERAL_PEOPLE',
    PERSON_WITHOUT_ADDRESS: 'memory.startingFacts.reason.PERSON_WITHOUT_ADDRESS',
    NOT_A_MEMBER: 'memory.startingFacts.reason.NOT_A_MEMBER',
    ALREADY_HELD: 'memory.startingFacts.reason.ALREADY_HELD',
    REPEATED: 'memory.startingFacts.reason.REPEATED',
} as const satisfies Record<StartingFactRefusal, string>;

export const MEMORY_KIND_LABEL_KEY = {
    FACT: 'behaviour.memory.category.FACT',
    PREFERENCE: 'behaviour.memory.category.PREFERENCE',
    PROCEDURE: 'behaviour.memory.category.PROCEDURE',
    OUTCOME: 'behaviour.memory.category.OUTCOME',
} as const satisfies Record<AgentMemoryCategory, string>;
