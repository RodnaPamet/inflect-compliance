/**
 * An agent as a work item's delegate (Islestone module 6.3; Islestone's ADR
 * 0003): the words, the limits and the shapes the server answers with and the
 * item's page reads. Client-safe and pure.
 *
 * A person stays the item's assignee and answers for the work; the agent works
 * in an agent session, asks there, and changes the item only by a proposal
 * somebody approves.
 */

/** Where an agent session stands. The last three have ended. */
export const DELEGATE_SESSION_STATUSES = ['PENDING', 'ACTIVE', 'AWAITING_INPUT', 'COMPLETE', 'ERROR', 'STALE'] as const;
export type DelegateSessionStatusName = (typeof DELEGATE_SESSION_STATUSES)[number];

/** A session holds its item while it is one of these (the partial unique index `DelegateSession_live_item`). */
export const LIVE_DELEGATE_STATUSES = ['PENDING', 'ACTIVE', 'AWAITING_INPUT'] as const satisfies readonly DelegateSessionStatusName[];
export type LiveDelegateStatus = (typeof LIVE_DELEGATE_STATUSES)[number];

export function isLiveDelegateStatus(status: DelegateSessionStatusName): boolean {
    return (LIVE_DELEGATE_STATUSES as readonly string[]).includes(status);
}

/** Why a session ended, by the status it ended in (the CHECK `DelegateSession_end_reason`). */
export const DELEGATE_END_REASONS = {
    COMPLETE: ['FINISHED', 'ENDED_BY_PERSON', 'DELEGATE_CHANGED', 'ASSIGNEE_CHANGED', 'ASSIGNEE_REMOVED', 'ITEM_CLOSED', 'ITEM_DELETED'],
    ERROR: ['AGENT_FAILED', 'KILLED', 'AGENT_NOT_ACTIVE', 'STARTER_NOT_AUTHORISED'],
    STALE: ['NOT_PICKED_UP', 'SILENT'],
} as const;
export type DelegateEndReason = (typeof DELEGATE_END_REASONS)[keyof typeof DELEGATE_END_REASONS][number];

/** What an entry is. A PROMPT is a person's; the others are the agent's. */
export const DELEGATE_ENTRY_KINDS = ['PROMPT', 'THOUGHT', 'ACTION', 'QUESTION', 'RESPONSE', 'ERROR'] as const;
export type DelegateEntryKindName = (typeof DELEGATE_ENTRY_KINDS)[number];

/** What an agent may write, as its tool names it. A RESPONSE or an ERROR ends the session. */
export const AGENT_ENTRY_KINDS = ['THOUGHT', 'ACTION', 'QUESTION', 'RESPONSE', 'ERROR'] as const satisfies readonly DelegateEntryKindName[];
export type AgentEntryKind = (typeof AGENT_ENTRY_KINDS)[number];

export const DELEGATE_LIMITS = {
    /** Characters of one entry. */
    entryText: 8000,
    /** Entries of one session. Past it an agent may still finish or say that it failed. */
    entries: 500,
    /** Sessions an item's read carries, newest first; a session's entries, the last ones. */
    sessionsShown: 10,
    entriesShown: 100,
    /** An agent's live sessions one read of its tool carries. */
    heldShown: 50,
} as const;

/**
 * The tools an agent works a session with (`src/lib/modules/pm/agent-tools.ts`).
 * An agent granted all three may be handed an item; without one it could not
 * see it, read it or answer.
 */
export const DELEGATE_TOOL_NAMES = ['pm_list_delegated_work', 'pm_get_delegated_work', 'pm_report_delegated_work'] as const;

/** The scope an agent's key needs to be handed an item. */
export const DELEGATE_KEY_SCOPE = 'pm_work_items:read';

/**
 * How long an agent may stay silent (the module map's 6.3, the owner's third
 * choice; these are what it recommends). One that runs elsewhere looks for work
 * when it looks, since nothing calls it, so it has a day to pick an item up. A
 * question waits without an end.
 */
export const DELEGATE_SILENCE = { pickUpMinutes: 24 * 60, silentMinutes: 30 } as const;

/** An agent a person may hand work to, as the picker lists it. */
export interface DelegateOption {
    id: string;
    name: string;
    /** The person who answers for the agent itself. */
    ownerUserId: string;
}

/** An item's agent as a list shows it (6.3b): on every list row and on the item's own read. */
export interface DelegateGlance {
    agentId: string;
    /** `null` once the agent has left the register. */
    name: string | null;
    /** Where its live session stands; `null` when none is live. */
    status: LiveDelegateStatus | null;
}

/** An agent that items the reader sees name, as the lists' filter offers it (`GET pm/delegates/in-use`, 6.3b). */
export interface DelegateInUse {
    id: string;
    /** `null` once the agent has left the register. */
    name: string | null;
}

export interface DelegateEntryDto {
    id: string;
    seq: number;
    kind: DelegateEntryKindName;
    /** The person who wrote a PROMPT; null for the agent's own. */
    authorUserId: string | null;
    /** Plain text. An agent's words are shown as text, never as markup. */
    text: string;
    proposalId: string | null;
    createdAt: Date;
}

export interface DelegateSessionDto {
    id: string;
    agent: { id: string; name: string | null };
    status: DelegateSessionStatusName;
    startedByUserId: string;
    createdAt: Date;
    pickedUpAt: Date | null;
    lastSignAt: Date | null;
    endedAt: Date | null;
    endReason: DelegateEndReason | null;
    endedByUserId: string | null;
    /** In order; the last `entriesShown` of them. */
    entries: DelegateEntryDto[];
    /** Entries before those shown. */
    earlierEntries: number;
}

/** What the item's page reads (`GET …/work-items/:id/delegate`). */
export interface WorkItemDelegateDto {
    /** The item's delegate; `ready` is false while the agent is stopped or not active. */
    delegate: { id: string; name: string | null; ready: boolean } | null;
    /** Newest first; the first is the live one while there is one. */
    sessions: DelegateSessionDto[];
    /** What the reader may do here. */
    affordances: { delegate: boolean; steer: boolean };
}
