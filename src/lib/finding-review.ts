/**
 * THE AUDIT TEAM'S REVIEW OF A FINDING (#6036, owner decisions 2026-11-30).
 *
 * Beside the remediation `status` (Open → … → Closed), a finding raised in an
 * audit is prepared by one auditor and reviewed by another:
 *
 *     DRAFT ──prepare──▶ PREPARED ──approve──▶ REVIEWED
 *       ▲                   │
 *       └──────return───────┘   (with the reviewer's notes)
 *
 * A finding whose state is NULL is not on the track: it was raised outside an
 * audit, or before the track existed.
 *
 * The reviewer is never the preparer and never the finding's assignee. While a
 * finding is PREPARED it is reviewed as written, and once REVIEWED it is the
 * cycle's record, so its text (title, description, type, severity) is frozen
 * in both states, for everyone.
 *
 * Pure and client-safe: the usecase (`usecases/finding-review.ts`) refuses
 * exactly what these functions name, and the finding's panel offers exactly
 * what they allow, so the two cannot disagree.
 */

export const FINDING_REVIEW_STATES = ['DRAFT', 'PREPARED', 'REVIEWED'] as const;
export type FindingReviewStateValue = (typeof FINDING_REVIEW_STATES)[number];

export const FINDING_REVIEW_ACTIONS = ['PREPARE', 'APPROVE', 'RETURN'] as const;
export type FindingReviewAction = (typeof FINDING_REVIEW_ACTIONS)[number];

/** Each action's one legal move. */
export const FINDING_REVIEW_TRANSITIONS: Readonly<
    Record<FindingReviewAction, { from: FindingReviewStateValue; to: FindingReviewStateValue }>
> = {
    PREPARE: { from: 'DRAFT', to: 'PREPARED' },
    APPROVE: { from: 'PREPARED', to: 'REVIEWED' },
    RETURN: { from: 'PREPARED', to: 'DRAFT' },
};

/** The text an auditor writes, frozen once the finding is prepared. */
export const FINDING_TEXT_FIELDS = ['title', 'description', 'type', 'severity'] as const;
export type FindingTextField = (typeof FINDING_TEXT_FIELDS)[number];

export function isFindingReviewState(value: unknown): value is FindingReviewStateValue {
    return typeof value === 'string' && (FINDING_REVIEW_STATES as readonly string[]).includes(value);
}

/** Whether a finding's text is frozen by its review state. */
export function isFindingTextFrozen(reviewState: string | null | undefined): boolean {
    return reviewState === 'PREPARED' || reviewState === 'REVIEWED';
}

export interface ReviewedFinding {
    reviewState: string | null;
    preparedByUserId: string | null;
    assigneeUserId: string | null;
}

export interface ReviewActor {
    userId: string;
    /** The audit fieldwork floor (`mayDoAuditFieldwork`). */
    mayDoFieldwork: boolean;
}

export type FindingReviewRefusal =
    | 'NO_FIELDWORK'
    | 'NOT_ON_REVIEW_TRACK'
    | 'WRONG_REVIEW_STATE'
    | 'REVIEWER_IS_PREPARER'
    | 'REVIEWER_IS_ASSIGNEE';

/**
 * Why `actor` may not take `action` on `finding`, or null when it may. Asked in
 * this order: the floor, the track, the state, then who the reviewer is.
 */
export function findingReviewRefusal(
    action: FindingReviewAction,
    finding: ReviewedFinding,
    actor: ReviewActor,
): FindingReviewRefusal | null {
    if (!actor.mayDoFieldwork) return 'NO_FIELDWORK';
    if (!isFindingReviewState(finding.reviewState)) return 'NOT_ON_REVIEW_TRACK';
    if (finding.reviewState !== FINDING_REVIEW_TRANSITIONS[action].from) return 'WRONG_REVIEW_STATE';
    if (action === 'APPROVE' || action === 'RETURN') {
        if (finding.preparedByUserId === actor.userId) return 'REVIEWER_IS_PREPARER';
        if (finding.assigneeUserId === actor.userId) return 'REVIEWER_IS_ASSIGNEE';
    }
    return null;
}

/** The actions `actor` may take on `finding` now, in display order. */
export function offeredFindingReviewActions(finding: ReviewedFinding, actor: ReviewActor): FindingReviewAction[] {
    return FINDING_REVIEW_ACTIONS.filter((a) => findingReviewRefusal(a, finding, actor) === null);
}

export interface TextEditedFinding {
    reviewState: string | null;
    raisedByUserId: string | null;
}

export interface TextEditor {
    userId: string;
    /** `canWrite` and `findings.edit`: the register's own edit. */
    editsFindings: boolean;
    /** `canRead` and `audits.fieldwork`: the Auditor's key. */
    holdsFieldworkKey: boolean;
}

export type FindingTextRefusal = 'NO_PERMISSION' | 'NOT_FINDING_RAISER' | 'FINDING_TEXT_FROZEN';

/**
 * Why `editor` may not change `finding`'s text, or null when it may. A register
 * editor may change any finding's text; a holder of the fieldwork key only the
 * text of findings it raised. Neither may change it once frozen.
 */
export function findingTextRefusal(finding: TextEditedFinding, editor: TextEditor): FindingTextRefusal | null {
    if (!editor.editsFindings) {
        if (!editor.holdsFieldworkKey) return 'NO_PERMISSION';
        if (!finding.raisedByUserId || finding.raisedByUserId !== editor.userId) return 'NOT_FINDING_RAISER';
    }
    if (isFindingTextFrozen(finding.reviewState)) return 'FINDING_TEXT_FROZEN';
    return null;
}
