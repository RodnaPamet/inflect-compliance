/**
 * An agent as a work item's delegate (Islestone module 6.3; Islestone's ADR
 * 0003): the words, the limits and the shapes the server answers with and the
 * item's page reads. Client-safe and pure.
 *
 * A person stays the item's assignee and answers for the work; the agent works
 * in an agent session, asks there, and changes the item only by a proposal
 * somebody approves.
 */
import type { ModuleProposalView } from '@/lib/modules/agent-proposal-view';
import type { ModuleRunRefusal, ModuleRunState } from '@/lib/modules/agent-run-types';

/** Where an agent session stands. The last three have ended. */
export const DELEGATE_SESSION_STATUSES = ['PENDING', 'ACTIVE', 'AWAITING_INPUT', 'COMPLETE', 'ERROR', 'STALE'] as const;
export type DelegateSessionStatusName = (typeof DELEGATE_SESSION_STATUSES)[number];

/** A session holds its item while it is one of these (the partial unique index `DelegateSession_live_item`). */
export const LIVE_DELEGATE_STATUSES = ['PENDING', 'ACTIVE', 'AWAITING_INPUT'] as const satisfies readonly DelegateSessionStatusName[];
export type LiveDelegateStatus = (typeof LIVE_DELEGATE_STATUSES)[number];

export function isLiveDelegateStatus(status: DelegateSessionStatusName): boolean {
    return (LIVE_DELEGATE_STATUSES as readonly string[]).includes(status);
}

/** What started a session: a person who handed the item over, one who named the agent in a comment, or a rule (6.3d). */
export const DELEGATE_INVOCATIONS = ['DELEGATION', 'MENTION', 'AUTOMATION'] as const;
export type DelegateInvocationName = (typeof DELEGATE_INVOCATIONS)[number];

/** Why a session ended, by the status it ended in (the CHECK `DelegateSession_end_reason`). */
export const DELEGATE_END_REASONS = {
    COMPLETE: ['FINISHED', 'ENDED_BY_PERSON', 'DELEGATE_CHANGED', 'ASSIGNEE_CHANGED', 'ASSIGNEE_REMOVED', 'ITEM_CLOSED', 'ITEM_DELETED'],
    /** The last four are of an agent that runs here (6.3c). */
    ERROR: ['AGENT_FAILED', 'KILLED', 'AGENT_NOT_ACTIVE', 'STARTER_NOT_AUTHORISED', 'NOT_STARTED', 'RUN_FAILED', 'RUN_STOPPED', 'ANSWER_WITHHELD'],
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
    /** Proposals of those sessions a read answers for, the newest (6.3e). */
    proposalsShown: 500,
    /** An agent's live sessions one read of its tool carries. */
    heldShown: 50,
    /**
     * Characters of a person's message to an agent that runs here (6.3c): with
     * what every run is told, it always fits whole in the engine's own bound
     * (`./run-text.ts`, `MODULE_RUN_TEXT_MAX`).
     */
    runPrompt: 3000,
} as const;

/**
 * What the server says of a proposal whose agent gave no reason, or one that may
 * not be shown: as it is queued, and, for one that is named only by its run's
 * result, how it stood then. Stored as it reads here; the item's page says it in the
 * reader's language.
 */
export const PROPOSAL_SAID = {
    proposed: 'Proposed a change.',
    waits: 'Proposed a change that waits for a person’s approval.',
    made: 'Made a change by itself, without an approval.',
} as const;

/**
 * The tools an agent works a session with (`src/lib/modules/pm/agent-tools.ts`).
 * An agent granted all three may be handed an item; without one it could not
 * see it, read it or answer.
 */
export const DELEGATE_TOOL_NAMES = ['pm_list_delegated_work', 'pm_get_delegated_work', 'pm_report_delegated_work'] as const;

/** The tool an agent that runs here must have in its version (6.3c): it is told the item's key and reads the rest itself. */
export const DELEGATE_RUN_TOOL_NAMES = ['pm_get_work_item'] as const;

/** The scope an agent's key needs to be handed an item. */
export const DELEGATE_KEY_SCOPE = 'pm_work_items:read';

/**
 * How long an agent may stay silent (the module map's 6.3, the owner's third
 * choice; these are what it recommends). One that runs elsewhere looks for work
 * when it looks, since nothing calls it, so it has a day to pick an item up. A
 * question waits without an end. An agent that runs here (6.3c) is not measured
 * by these two, since its run has the engine's own bounds; `untoldMinutes` is
 * how long after its run was last seen at work a session waits for the result of
 * one that has ended, which is longer than the Platform tries to bring it.
 */
export const DELEGATE_SILENCE = { pickUpMinutes: 24 * 60, silentMinutes: 30, untoldMinutes: 48 * 60 } as const;

/** An agent a person may hand work to, as the picker lists it. */
export interface DelegateOption {
    id: string;
    name: string;
    /** The person who answers for the agent itself. */
    ownerUserId: string;
    /** Whether handing it an item starts it here (6.3c); one that runs elsewhere looks for its work itself. */
    runsHere: boolean;
    /** What the plan includes for the month is used up (8.1c), so one that runs here cannot start before the next. */
    monthUsedUp?: true;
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

/** The agent a comment asked (6.3d), and the agent session it is asked in. */
export interface AskedAgent {
    id: string;
    /** `null` once the agent has left the register. */
    name: string | null;
    sessionId: string;
}

/** The agent that made a change or wrote a comment by itself, with the rights of the person named beside it and with nobody approving it (6.3e). */
export interface WritingAgent {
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
    /** The comment a PROMPT was written in (6.3d), and whether that has been deleted since: the words stay, and lead nowhere. */
    commentId: string | null;
    commentDeleted: boolean;
    /** The keys the agent's words name that are no work item the reader's projects hold now (gate H7). Absent where there are none. */
    unknownKeys?: string[];
    createdAt: Date;
}

export interface DelegateSessionDto {
    id: string;
    agent: { id: string; name: string | null };
    status: DelegateSessionStatusName;
    /** Whoever the agent works for, and with whose rights: the person who asked, or the one a rule asks as. */
    startedByUserId: string;
    /** The automation rule that handed the item over (6.3d), named to every reader as in the item's Activity; one purged with its project has no name. `null` when a person did. */
    startedByRule: { id: string; name: string | null } | null;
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
    /** Whether the agent runs here (6.3c): what a person writes starts its next run. */
    runsHere: boolean;
    /** Its run that has not ended: where it stands, and its id for whoever may open agent runs. */
    run: { id: string | null; state: Exclude<ModuleRunState, 'ENDED'> } | null;
    /**
     * The tokens its runs here have used so far; the budgets of its agent and
     * of the item's project count them (6.3f). `null` while there is nothing to
     * say: it has had no run, its agent runs elsewhere, where the Platform
     * counts nothing, or it is older than the Platform keeps its runs' requests.
     */
    tokensUsed: number | null;
    /** Why its run could not start: what ended the session (`NOT_STARTED`), or `BUSY` while it waits for a place. */
    startRefusal: ModuleRunRefusal | null;
}

/** What an agent proposed in a session (6.3e): how it stands, and, while it waits, what it would change. */
export interface DelegateProposalDto extends ModuleProposalView {
    sessionId: string;
}

/** What the item's page reads (`GET …/work-items/:id/delegate`). */
export interface WorkItemDelegateDto {
    /** The item's delegate; `ready` is false while the agent is stopped or not active. */
    delegate: { id: string; name: string | null; ready: boolean } | null;
    /** Newest first; the first is the live one while there is one. */
    sessions: DelegateSessionDto[];
    /** What the entries of those sessions propose, in the order they were named (6.3e). */
    proposals: DelegateProposalDto[];
    /** What the reader may do here; `decide`: approve and reject what the item's agent proposes, as far as each proposal allows. */
    affordances: { delegate: boolean; steer: boolean; decide: boolean };
    /** What the reader writes to the live session's agent would start it, and it cannot start before the next month (8.1c). */
    monthUsedUp?: true;
}
