/**
 * The Memory page's wire shapes and pure helpers (agent memory, Step 9).
 * Client-safe: no server imports. Dates arrive as ISO strings.
 */
export const MEMORY_AGENT_STATUSES = ['DRAFT', 'ACTIVE', 'SUSPENDED', 'RETIRED'] as const;
export type MemoryAgentStatus = (typeof MEMORY_AGENT_STATUSES)[number];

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
    guardVerdict: string;
    profileVersion: number | null;
    sourceRunId: string | null;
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

/** The two API paths the page reads, relative to the tenant's API root. */
export function agentMemoriesPath(agentId: string, includeHistory: boolean): string {
    return `/admin/agents/${encodeURIComponent(agentId)}/memories${includeHistory ? '?history=1' : ''}`;
}
export const MEMORY_INDEX_PATH = '/admin/agents/memories';
