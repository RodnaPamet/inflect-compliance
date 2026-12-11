/**
 * A CLIENT'S EVIDENCE REQUESTS — WHICH IT READS, AND WHAT IT MAY DO
 * (Infleqt Audit 2b, #6232; owner decisions 8, 19 and 44-47 in
 * docs/infleqt-audit-roadmap.md).
 *
 * A Client is a person at the audited company. Its membership carries a
 * level, and the level decides its reach:
 *
 *   • Every Client sees only requests that are OUT WITH THE COMPANY: OPEN,
 *     SUBMITTED, RETURNED and ACCEPTED. A DRAFT is the auditors' working copy,
 *     and a CANCELLED request is withdrawn; neither is ever a Client's.
 *   • A CONTRIBUTOR sees the requests asked of it (it is a requestee), and no
 *     others.
 *   • A MANAGER sees every such request of the company.
 *   • Linking evidence, submitting and commenting are for the person a request
 *     is asked of, at either level. A manager on a request not asked of them
 *     reads it and adds colleagues to it; to act on it, they add themselves.
 *   • Adding colleagues is the manager's, while the company is answering
 *     (OPEN or RETURNED). It only adds: nobody already on the request is taken
 *     off, and the request still names at most five people to answer it.
 *
 * Pure and client-safe: the policy throws on these answers, a where-builder
 * reads the same visibility rule into a query, and a page offers exactly
 * `clientOfferedActions`, so none of them can disagree.
 */
import {
    LINKABLE_STATUSES,
    MAX_PEOPLE_PER_SIDE,
    TRANSITION_RULES,
    type EvidenceRequestStatus,
} from '@/lib/audit-evidence-requests/rules';

export const CLIENT_LEVELS = ['MANAGER', 'CONTRIBUTOR'] as const;
export type ClientLevel = (typeof CLIENT_LEVELS)[number];

export function isClientLevel(value: unknown): value is ClientLevel {
    return typeof value === 'string' && (CLIENT_LEVELS as readonly string[]).includes(value);
}

/** The statuses in which a request is out with the company. An allowlist: a new status is not a Client's. */
export const CLIENT_VISIBLE_STATUSES = ['OPEN', 'SUBMITTED', 'RETURNED', 'ACCEPTED'] as const satisfies readonly EvidenceRequestStatus[];

/** A manager adds colleagues only while the company is answering. */
export const CLIENT_REASSIGN_STATUSES = ['OPEN', 'RETURNED'] as const satisfies readonly EvidenceRequestStatus[];

export interface ClientViewer {
    userId: string;
    level: ClientLevel;
}

export interface ClientRequestFacts {
    status: EvidenceRequestStatus;
    requesteeIds: readonly string[];
    /** The audit is COMPLETED or CANCELLED: its requests are read-only. */
    auditReadOnly: boolean;
}

export const CLIENT_ACTIONS = ['READ', 'LINK', 'SUBMIT', 'COMMENT', 'REASSIGN'] as const;
export type ClientAction = (typeof CLIENT_ACTIONS)[number];

/**
 * Why a Client may not do something. The first three are about WHO; the last
 * two are about WHEN, and lift when the request or the audit moves.
 */
export const CLIENT_REFUSAL = {
    /** Not out with the company, or (a contributor) not asked of them. Reads as missing. */
    NOT_VISIBLE: 'CLIENT_REQUEST_NOT_VISIBLE',
    /** The request is visible, but not asked of this person. */
    NOT_ASKED: 'CLIENT_REQUEST_NOT_ASKED_OF_YOU',
    /** Only a Client manager adds colleagues. */
    NOT_A_MANAGER: 'CLIENT_NOT_A_MANAGER',
    WRONG_STATUS: 'CLIENT_REQUEST_WRONG_STATUS',
    AUDIT_READ_ONLY: 'CLIENT_AUDIT_READ_ONLY',
} as const;
export type ClientRefusal = (typeof CLIENT_REFUSAL)[keyof typeof CLIENT_REFUSAL];

/** The refusals about WHO acts. The policy records an `AUTHZ_DENIED` row for these and for nothing else. */
export const CLIENT_WHO_REFUSALS: readonly ClientRefusal[] = [
    CLIENT_REFUSAL.NOT_VISIBLE,
    CLIENT_REFUSAL.NOT_ASKED,
    CLIENT_REFUSAL.NOT_A_MANAGER,
];

export function isClientVisibleStatus(status: EvidenceRequestStatus): boolean {
    return (CLIENT_VISIBLE_STATUSES as readonly string[]).includes(status);
}

export function isAskedOf(viewer: Pick<ClientViewer, 'userId'>, r: Pick<ClientRequestFacts, 'requesteeIds'>): boolean {
    return r.requesteeIds.includes(viewer.userId);
}

/** Whether this Client reads this request at all. */
export function clientMayRead(viewer: ClientViewer, r: ClientRequestFacts): boolean {
    if (!isClientLevel(viewer.level)) return false;
    if (!isClientVisibleStatus(r.status)) return false;
    return viewer.level === 'MANAGER' || isAskedOf(viewer, r);
}

/** Why `viewer` may not take `action` on `r`, or null when they may. */
export function clientRefusal(viewer: ClientViewer, r: ClientRequestFacts, action: ClientAction): ClientRefusal | null {
    if (!clientMayRead(viewer, r)) return CLIENT_REFUSAL.NOT_VISIBLE;
    switch (action) {
        case 'READ':
            return null;
        case 'REASSIGN':
            if (viewer.level !== 'MANAGER') return CLIENT_REFUSAL.NOT_A_MANAGER;
            if (r.auditReadOnly) return CLIENT_REFUSAL.AUDIT_READ_ONLY;
            if (!(CLIENT_REASSIGN_STATUSES as readonly string[]).includes(r.status)) return CLIENT_REFUSAL.WRONG_STATUS;
            return null;
        case 'LINK':
        case 'SUBMIT':
        case 'COMMENT': {
            if (!isAskedOf(viewer, r)) return CLIENT_REFUSAL.NOT_ASKED;
            if (r.auditReadOnly) return CLIENT_REFUSAL.AUDIT_READ_ONLY;
            if (action === 'LINK' && !LINKABLE_STATUSES.includes(r.status)) return CLIENT_REFUSAL.WRONG_STATUS;
            if (action === 'SUBMIT' && !TRANSITION_RULES.SUBMIT.from.includes(r.status)) return CLIENT_REFUSAL.WRONG_STATUS;
            return null;
        }
    }
    // Every action is handled above; `tsc` fails here if one is added and not.
    const unhandled: never = action;
    return unhandled;
}

export type ClientOfferedActions = Record<Exclude<ClientAction, 'READ'>, boolean>;

/** What a Client's page offers this viewer on this request. */
export function clientOfferedActions(viewer: ClientViewer, r: ClientRequestFacts): ClientOfferedActions {
    return {
        LINK: clientRefusal(viewer, r, 'LINK') === null,
        SUBMIT: clientRefusal(viewer, r, 'SUBMIT') === null,
        COMMENT: clientRefusal(viewer, r, 'COMMENT') === null,
        REASSIGN: clientRefusal(viewer, r, 'REASSIGN') === null,
    };
}

export const CLIENT_REASSIGN_REFUSAL = {
    /** Everybody named is on the request already. */
    NOTHING_ADDED: 'CLIENT_REASSIGN_NOTHING_ADDED',
    /** Somebody named is not an ACTIVE Client of this workspace. */
    NOT_A_COLLEAGUE: 'CLIENT_REASSIGN_NOT_A_COLLEAGUE',
    /** The request would name more than five people to answer it. */
    TOO_MANY: 'CLIENT_REASSIGN_TOO_MANY_REQUESTEES',
} as const;
export type ClientReassignRefusal = (typeof CLIENT_REASSIGN_REFUSAL)[keyof typeof CLIENT_REASSIGN_REFUSAL];

/**
 * Whether adding `addIds` to a request now answered by `currentRequesteeIds`
 * is a valid reassignment, given the workspace's ACTIVE Clients. It only adds
 * (owner decision 47): the result is the current requestees plus the new ones.
 */
export function clientReassignRefusal(
    currentRequesteeIds: readonly string[],
    addIds: readonly string[],
    activeClientIds: ReadonlySet<string>,
): ClientReassignRefusal | null {
    const current = new Set(currentRequesteeIds);
    const added = [...new Set(addIds)].filter((id) => !current.has(id));
    if (added.length === 0) return CLIENT_REASSIGN_REFUSAL.NOTHING_ADDED;
    if (added.some((id) => !activeClientIds.has(id))) return CLIENT_REASSIGN_REFUSAL.NOT_A_COLLEAGUE;
    if (current.size + added.length > MAX_PEOPLE_PER_SIDE) return CLIENT_REASSIGN_REFUSAL.TOO_MANY;
    return null;
}
