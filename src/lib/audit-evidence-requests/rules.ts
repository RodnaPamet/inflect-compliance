/**
 * EVIDENCE REQUESTS — WHO MAY DO WHAT, AND WHEN (auditor step 9, #6038; owner
 * decisions of 2026-12-01, decision 10 in docs/auditor-workspace-design.md).
 *
 * A request moves DRAFT → OPEN → SUBMITTED → ACCEPTED, with RETURNED (back to
 * the client, with a reason) and CANCELLED. An ACCEPTED request can be
 * reopened (→ RETURNED, with a reason).
 *
 * Two sides, each at most five people, nobody on both:
 *   • REQUESTERS — listed on the request AND on the audit fieldwork floor.
 *     Any of them edits, opens, accepts, returns, reopens and cancels.
 *   • REQUESTEES — listed on the request AND holding `evidence.upload`. Any
 *     of them links evidence and submits.
 * Nobody accepts a response they submitted.
 *
 * A DRAFT is the auditor side's working copy: only fieldwork holders see it.
 *
 * Pure and client-safe: the use case throws on these answers, and a page
 * offers exactly the actions `offeredActions` returns, so the two cannot
 * disagree.
 */
import { mayDoAuditFieldwork, type FieldworkPermissionInput } from '@/lib/audit-fieldwork';
import type { PermissionSet } from '@/lib/permissions';
import { RESTRICTION_STATUSES } from './restrictions';

export const EVIDENCE_REQUEST_STATUSES = ['DRAFT', 'OPEN', 'SUBMITTED', 'RETURNED', 'ACCEPTED', 'CANCELLED'] as const;
export type EvidenceRequestStatus = (typeof EVIDENCE_REQUEST_STATUSES)[number];

export const MAX_PEOPLE_PER_SIDE = 5;
export const EVIDENCE_REQUEST_TITLE_MAX = 200;
export const EVIDENCE_REQUEST_TEXT_MAX = 5000;

export const EVIDENCE_REQUEST_TRANSITIONS = ['OPEN', 'SUBMIT', 'ACCEPT', 'RETURN', 'REOPEN', 'CANCEL'] as const;
export type EvidenceRequestTransition = (typeof EVIDENCE_REQUEST_TRANSITIONS)[number];

type Side = 'REQUESTER' | 'REQUESTEE';

interface TransitionRule {
    from: readonly EvidenceRequestStatus[];
    to: EvidenceRequestStatus;
    by: Side;
    needsReason: boolean;
}

/** The whole status machine. Anything not here is refused. */
export const TRANSITION_RULES: Readonly<Record<EvidenceRequestTransition, TransitionRule>> = Object.freeze({
    OPEN: { from: ['DRAFT'], to: 'OPEN', by: 'REQUESTER', needsReason: false },
    SUBMIT: { from: ['OPEN', 'RETURNED'], to: 'SUBMITTED', by: 'REQUESTEE', needsReason: false },
    ACCEPT: { from: ['SUBMITTED'], to: 'ACCEPTED', by: 'REQUESTER', needsReason: false },
    RETURN: { from: ['SUBMITTED'], to: 'RETURNED', by: 'REQUESTER', needsReason: true },
    REOPEN: { from: ['ACCEPTED'], to: 'RETURNED', by: 'REQUESTER', needsReason: true },
    CANCEL: { from: ['DRAFT', 'OPEN', 'SUBMITTED', 'RETURNED'], to: 'CANCELLED', by: 'REQUESTER', needsReason: false },
});

/** A request's title, description, due date, pointers and people change only here. */
export const EDITABLE_STATUSES: readonly EvidenceRequestStatus[] = ['DRAFT', 'OPEN', 'RETURNED'];
/** Evidence is linked and unlinked only while the client is answering. */
export const LINKABLE_STATUSES: readonly EvidenceRequestStatus[] = ['OPEN', 'RETURNED'];

export interface EvidenceRequestViewer extends FieldworkPermissionInput {
    userId: string;
    appPermissions?: Pick<PermissionSet, 'audits' | 'evidence'> | null;
}

export interface EvidenceRequestFacts {
    status: EvidenceRequestStatus;
    requesterIds: readonly string[];
    requesteeIds: readonly string[];
    submittedByUserId: string | null;
    /** The audit is COMPLETED or CANCELLED: its requests are read-only. */
    auditReadOnly: boolean;
}

export function isRequester(viewer: EvidenceRequestViewer, r: Pick<EvidenceRequestFacts, 'requesterIds'>): boolean {
    return r.requesterIds.includes(viewer.userId) && mayDoAuditFieldwork(viewer);
}

export function isRequestee(viewer: EvidenceRequestViewer, r: Pick<EvidenceRequestFacts, 'requesteeIds'>): boolean {
    return r.requesteeIds.includes(viewer.userId) && viewer.appPermissions?.evidence?.upload === true;
}

/** What decides whether a request was ever sent. */
export interface SentFacts {
    status: EvidenceRequestStatus | string;
    openedAt: Date | string | null;
}

/**
 * A request nobody was ever asked: a draft, or a draft that was cancelled.
 * Cancelling a draft does not publish it (4UH): it stays the auditors' working
 * copy, seen by whom a draft is seen and announced to nobody.
 */
export function neverSent(r: SentFacts): boolean {
    return r.status === 'DRAFT' || (r.status === 'CANCELLED' && r.openedAt === null);
}

/** `neverSent` as a Prisma where, for the reads that leave such requests out: `NOT: NEVER_SENT_WHERE`. */
export const NEVER_SENT_WHERE = {
    OR: [{ status: 'DRAFT' as const }, { status: 'CANCELLED' as const, openedAt: null }],
};

/** A request never sent is seen only by fieldwork holders; every other one by every audit reader. */
export function maySeeEvidenceRequest(viewer: EvidenceRequestViewer, r: SentFacts): boolean {
    if (viewer.appPermissions?.audits?.view !== true) return false;
    return !neverSent(r) || mayDoAuditFieldwork(viewer);
}

export type EvidenceRequestRefusal =
    | 'AUDIT_READ_ONLY'
    | 'WRONG_STATUS'
    | 'NOT_A_REQUESTER'
    | 'NOT_A_REQUESTEE'
    | 'ACCEPTOR_IS_SUBMITTER'
    | 'REASON_REQUIRED';

/** Why `viewer` may not take `transition` on `r`, or null when they may. */
export function transitionRefusal(
    viewer: EvidenceRequestViewer,
    r: EvidenceRequestFacts,
    transition: EvidenceRequestTransition,
    reason?: string | null,
): EvidenceRequestRefusal | null {
    const rule = TRANSITION_RULES[transition];
    if (r.auditReadOnly) return 'AUDIT_READ_ONLY';
    if (!rule.from.includes(r.status)) return 'WRONG_STATUS';
    if (rule.by === 'REQUESTER' && !isRequester(viewer, r)) return 'NOT_A_REQUESTER';
    if (rule.by === 'REQUESTEE' && !isRequestee(viewer, r)) return 'NOT_A_REQUESTEE';
    if (transition === 'ACCEPT' && r.submittedByUserId === viewer.userId) return 'ACCEPTOR_IS_SUBMITTER';
    if (rule.needsReason && !(reason ?? '').trim()) return 'REASON_REQUIRED';
    return null;
}

export function editRefusal(viewer: EvidenceRequestViewer, r: EvidenceRequestFacts): EvidenceRequestRefusal | null {
    if (r.auditReadOnly) return 'AUDIT_READ_ONLY';
    if (!EDITABLE_STATUSES.includes(r.status)) return 'WRONG_STATUS';
    if (!isRequester(viewer, r)) return 'NOT_A_REQUESTER';
    return null;
}

/**
 * Why `viewer` may not change a request's restrictions on the client
 * (Infleqt Audit 4Ul, decision 151): the edit rule's person (a requester doing
 * fieldwork, the audit live), at any status before acceptance.
 */
export function restrictionRefusal(viewer: EvidenceRequestViewer, r: EvidenceRequestFacts): EvidenceRequestRefusal | null {
    if (r.auditReadOnly) return 'AUDIT_READ_ONLY';
    if (!(RESTRICTION_STATUSES as readonly string[]).includes(r.status)) return 'WRONG_STATUS';
    if (!isRequester(viewer, r)) return 'NOT_A_REQUESTER';
    return null;
}

export function linkRefusal(viewer: EvidenceRequestViewer, r: EvidenceRequestFacts): EvidenceRequestRefusal | null {
    if (r.auditReadOnly) return 'AUDIT_READ_ONLY';
    if (!LINKABLE_STATUSES.includes(r.status)) return 'WRONG_STATUS';
    if (!isRequestee(viewer, r)) return 'NOT_A_REQUESTEE';
    return null;
}

export interface OfferedActions {
    edit: boolean;
    link: boolean;
    transitions: EvidenceRequestTransition[];
}

/** What a page offers this viewer on this request. A reason is supplied by the dialog, so it is not asked here. */
export function offeredActions(viewer: EvidenceRequestViewer, r: EvidenceRequestFacts): OfferedActions {
    return {
        edit: editRefusal(viewer, r) === null,
        link: linkRefusal(viewer, r) === null,
        transitions: EVIDENCE_REQUEST_TRANSITIONS.filter((t) => transitionRefusal(viewer, r, t, 'x') === null),
    };
}

/** `R-3`: how a request is named everywhere. */
export function evidenceRequestLabel(number: number): string {
    return `R-${number}`;
}

/** Refusals about the people on a request, before anything is written. */
export type PeopleRefusal = 'NO_REQUESTEE' | 'TOO_MANY_REQUESTERS' | 'TOO_MANY_REQUESTEES' | 'ON_BOTH_SIDES';

/**
 * A draft may name nobody to answer it yet (an import saved as drafts); a
 * request that is out with the client names one to five.
 */
export function peopleRefusal(
    requesterIds: readonly string[],
    requesteeIds: readonly string[],
    status: EvidenceRequestStatus,
): PeopleRefusal | null {
    const reqs = new Set(requesterIds);
    const recs = new Set(requesteeIds);
    if (recs.size === 0 && status !== 'DRAFT' && status !== 'CANCELLED') return 'NO_REQUESTEE';
    if (reqs.size > MAX_PEOPLE_PER_SIDE) return 'TOO_MANY_REQUESTERS';
    if (recs.size > MAX_PEOPLE_PER_SIDE) return 'TOO_MANY_REQUESTEES';
    for (const id of recs) if (reqs.has(id)) return 'ON_BOTH_SIDES';
    return null;
}
