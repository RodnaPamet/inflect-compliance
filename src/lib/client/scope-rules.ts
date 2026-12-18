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
 *   • Recalling a submitted request (3b, owner decision 63) is for anybody it
 *     is asked of, or a manager, while it is SUBMITTED: once an auditor has
 *     accepted or returned it, there is nothing to recall. It goes back to
 *     OPEN. A Client's recall is the Client's own step, not one of the status
 *     machine's: an auditor-side requestee has no recall.
 *   • An item a Client added (an upload or a web link) is removed only by the
 *     person who added it, while the request is OPEN or RETURNED, and never
 *     once an acceptance put it into the register (owner decision 64).
 *   • The firm narrows one request with its restrictions (4Ul, decisions
 *     148-151; `src/lib/audit-evidence-requests/restrictions.ts`): with
 *     `visibility` a manager not asked does not see it; with `colleagues`
 *     nobody adds colleagues to it; with `downloads` a Client downloads only
 *     the files it uploaded itself (the firm's templates stay open). A
 *     restriction only takes away; none of them widens anything.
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
import type { RequestRestrictions } from '@/lib/audit-evidence-requests/restrictions';

export const CLIENT_LEVELS = ['MANAGER', 'CONTRIBUTOR'] as const;
export type ClientLevel = (typeof CLIENT_LEVELS)[number];

export function isClientLevel(value: unknown): value is ClientLevel {
    return typeof value === 'string' && (CLIENT_LEVELS as readonly string[]).includes(value);
}

/** The statuses in which a request is out with the company. An allowlist: a new status is not a Client's. */
export const CLIENT_VISIBLE_STATUSES = ['OPEN', 'SUBMITTED', 'RETURNED', 'ACCEPTED'] as const satisfies readonly EvidenceRequestStatus[];

/** A manager adds colleagues only while the company is answering. */
export const CLIENT_REASSIGN_STATUSES = ['OPEN', 'RETURNED'] as const satisfies readonly EvidenceRequestStatus[];

/** A Client's recall: a submitted request goes back to the company, still undecided. */
export const CLIENT_RECALL = { from: ['SUBMITTED'], to: 'OPEN' } as const satisfies {
    from: readonly EvidenceRequestStatus[];
    to: EvidenceRequestStatus;
};

export interface ClientViewer {
    userId: string;
    level: ClientLevel;
}

export interface ClientRequestFacts {
    status: EvidenceRequestStatus;
    requesteeIds: readonly string[];
    /** The audit is COMPLETED or CANCELLED: its requests are read-only. */
    auditReadOnly: boolean;
    /** The firm's restrictions on this request (4Ul). */
    restrictions: RequestRestrictions;
}

export const CLIENT_ACTIONS = ['READ', 'LINK', 'SUBMIT', 'COMMENT', 'REASSIGN', 'RECALL'] as const;
export type ClientAction = (typeof CLIENT_ACTIONS)[number];

/**
 * Why a Client may not do something. The first four are about WHO (the
 * fourth is the firm's own choice on the request, 4Ul); the last two are
 * about WHEN, and lift when the request or the audit moves.
 */
export const CLIENT_REFUSAL = {
    /** Not out with the company, or (a contributor) not asked of them. Reads as missing. */
    NOT_VISIBLE: 'CLIENT_REQUEST_NOT_VISIBLE',
    /** The request is visible, but not asked of this person. */
    NOT_ASKED: 'CLIENT_REQUEST_NOT_ASKED_OF_YOU',
    /** Only a Client manager adds colleagues. */
    NOT_A_MANAGER: 'CLIENT_NOT_A_MANAGER',
    /** The firm set this request so that only the firm changes who it is asked of (4Ul). */
    COLLEAGUES_LOCKED: 'CLIENT_REQUEST_COLLEAGUES_LOCKED',
    WRONG_STATUS: 'CLIENT_REQUEST_WRONG_STATUS',
    AUDIT_READ_ONLY: 'CLIENT_AUDIT_READ_ONLY',
} as const;
export type ClientRefusal = (typeof CLIENT_REFUSAL)[keyof typeof CLIENT_REFUSAL];

/** The refusals about WHO acts. The policy records an `AUTHZ_DENIED` row for these and for nothing else. */
export const CLIENT_WHO_REFUSALS: readonly ClientRefusal[] = [
    CLIENT_REFUSAL.NOT_VISIBLE,
    CLIENT_REFUSAL.NOT_ASKED,
    CLIENT_REFUSAL.NOT_A_MANAGER,
    CLIENT_REFUSAL.COLLEAGUES_LOCKED,
];

export function isClientVisibleStatus(status: EvidenceRequestStatus): boolean {
    return (CLIENT_VISIBLE_STATUSES as readonly string[]).includes(status);
}

export function isAskedOf(viewer: Pick<ClientViewer, 'userId'>, r: Pick<ClientRequestFacts, 'requesteeIds'>): boolean {
    return r.requesteeIds.includes(viewer.userId);
}

/**
 * Whether this Client reads this request at all: asked of them, or a manager
 * while the firm has not kept the request to the people asked (4Ul).
 */
export function clientMayRead(viewer: ClientViewer, r: ClientRequestFacts): boolean {
    if (!isClientLevel(viewer.level)) return false;
    if (!isClientVisibleStatus(r.status)) return false;
    if (isAskedOf(viewer, r)) return true;
    return viewer.level === 'MANAGER' && r.restrictions.visibility === false;
}

/** Why `viewer` may not take `action` on `r`, or null when they may. */
export function clientRefusal(viewer: ClientViewer, r: ClientRequestFacts, action: ClientAction): ClientRefusal | null {
    if (!clientMayRead(viewer, r)) return CLIENT_REFUSAL.NOT_VISIBLE;
    switch (action) {
        case 'READ':
            return null;
        case 'REASSIGN':
            if (viewer.level !== 'MANAGER') return CLIENT_REFUSAL.NOT_A_MANAGER;
            if (r.restrictions.colleagues !== false) return CLIENT_REFUSAL.COLLEAGUES_LOCKED;
            if (r.auditReadOnly) return CLIENT_REFUSAL.AUDIT_READ_ONLY;
            if (!(CLIENT_REASSIGN_STATUSES as readonly string[]).includes(r.status)) return CLIENT_REFUSAL.WRONG_STATUS;
            return null;
        case 'RECALL':
            if (viewer.level !== 'MANAGER' && !isAskedOf(viewer, r)) return CLIENT_REFUSAL.NOT_ASKED;
            if (r.auditReadOnly) return CLIENT_REFUSAL.AUDIT_READ_ONLY;
            if (!(CLIENT_RECALL.from as readonly string[]).includes(r.status)) return CLIENT_REFUSAL.WRONG_STATUS;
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
        RECALL: clientRefusal(viewer, r, 'RECALL') === null,
    };
}

export const CLIENT_ITEM_REFUSAL = {
    /** Only the person who added an item removes it. */
    NOT_YOURS: 'CLIENT_ITEM_NOT_YOURS',
    /** An acceptance put the item into the register; it stays. */
    PROMOTED: 'CLIENT_ITEM_PROMOTED',
    /** The firm kept this request's files to their uploaders (4Ul); this one is a colleague's. */
    DOWNLOAD_RESTRICTED: 'CLIENT_ITEM_DOWNLOAD_RESTRICTED',
} as const;
export type ClientItemRefusal = (typeof CLIENT_ITEM_REFUSAL)[keyof typeof CLIENT_ITEM_REFUSAL];

export interface ClientItemFacts {
    addedByUserId: string;
    promoted: boolean;
}

/**
 * Why `viewer` may not remove `item` from `r`, or null when they may: the
 * request's own rule for adding (asked of them, Open or Returned, the audit
 * live), then the item's (theirs, not yet in the register).
 */
export function clientItemRemovalRefusal(
    viewer: ClientViewer,
    r: ClientRequestFacts,
    item: ClientItemFacts,
): ClientRefusal | ClientItemRefusal | null {
    const onRequest = clientRefusal(viewer, r, 'LINK');
    if (onRequest) return onRequest;
    if (item.addedByUserId !== viewer.userId) return CLIENT_ITEM_REFUSAL.NOT_YOURS;
    if (item.promoted) return CLIENT_ITEM_REFUSAL.PROMOTED;
    return null;
}

/**
 * Why `viewer` may not download the file of `item` on `r`, or null when they
 * may (4Ul, decision 149): whoever reads the request, unless the firm kept its
 * files to their uploaders and this one is somebody else's. A template file is
 * never an item, so this never stops one.
 */
export function clientItemDownloadRefusal(
    viewer: ClientViewer,
    r: ClientRequestFacts,
    item: Pick<ClientItemFacts, 'addedByUserId'>,
): ClientRefusal | ClientItemRefusal | null {
    const onRequest = clientRefusal(viewer, r, 'READ');
    if (onRequest) return onRequest;
    if (r.restrictions.downloads !== false && item.addedByUserId !== viewer.userId) return CLIENT_ITEM_REFUSAL.DOWNLOAD_RESTRICTED;
    return null;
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
