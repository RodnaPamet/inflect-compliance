/**
 * #6036 — the audit team's review of a finding, as pure rules
 * (`src/lib/finding-review.ts`). The usecase refuses by these and the panel
 * offers by these, so this table is the contract both read.
 *
 *   • each action has one legal move: prepare Draft → Prepared, approve
 *     Prepared → Reviewed, return Prepared → Draft;
 *   • the reviewer (approve or return) is never the preparer and never the
 *     assignee; the preparer may be anyone with fieldwork;
 *   • a finding off the track is refused, and so is anyone without fieldwork;
 *   • the text: a register editor changes any finding's text, the fieldwork
 *     key only the text of findings its holder raised, and nobody a prepared or
 *     reviewed finding's.
 */
import {
    FINDING_REVIEW_TRANSITIONS,
    findingReviewRefusal,
    findingTextRefusal,
    isFindingTextFrozen,
    offeredFindingReviewActions,
} from '@/lib/finding-review';

const A = 'auditor-a';
const B = 'auditor-b';
const C = 'client-c';

const finding = (over: Partial<{ reviewState: string | null; preparedByUserId: string | null; assigneeUserId: string | null }> = {}) => ({
    reviewState: 'DRAFT' as string | null,
    preparedByUserId: null as string | null,
    assigneeUserId: null as string | null,
    ...over,
});
const actor = (userId: string, mayDoFieldwork = true) => ({ userId, mayDoFieldwork });

describe('the moves', () => {
    it('prepare, approve and return each have one legal move', () => {
        expect(FINDING_REVIEW_TRANSITIONS).toEqual({
            PREPARE: { from: 'DRAFT', to: 'PREPARED' },
            APPROVE: { from: 'PREPARED', to: 'REVIEWED' },
            RETURN: { from: 'PREPARED', to: 'DRAFT' },
        });
    });

    it('a Draft finding offers prepare; a Prepared one offers approve and return to another auditor; a Reviewed one nothing', () => {
        expect(offeredFindingReviewActions(finding(), actor(A))).toEqual(['PREPARE']);
        expect(offeredFindingReviewActions(finding({ reviewState: 'PREPARED', preparedByUserId: A }), actor(B))).toEqual([
            'APPROVE',
            'RETURN',
        ]);
        expect(offeredFindingReviewActions(finding({ reviewState: 'REVIEWED', preparedByUserId: A }), actor(B))).toEqual([]);
    });

    it('a move from the wrong state is refused by name', () => {
        expect(findingReviewRefusal('APPROVE', finding(), actor(B))).toBe('WRONG_REVIEW_STATE');
        expect(findingReviewRefusal('PREPARE', finding({ reviewState: 'REVIEWED' }), actor(A))).toBe('WRONG_REVIEW_STATE');
    });
});

describe('who reviews', () => {
    const prepared = finding({ reviewState: 'PREPARED', preparedByUserId: A, assigneeUserId: C });

    it('never the preparer', () => {
        expect(findingReviewRefusal('APPROVE', prepared, actor(A))).toBe('REVIEWER_IS_PREPARER');
        expect(findingReviewRefusal('RETURN', prepared, actor(A))).toBe('REVIEWER_IS_PREPARER');
        expect(offeredFindingReviewActions(prepared, actor(A))).toEqual([]);
    });

    it('never the assignee', () => {
        expect(findingReviewRefusal('APPROVE', prepared, actor(C))).toBe('REVIEWER_IS_ASSIGNEE');
    });

    it('anyone else with fieldwork; nobody without it, and nothing off the track', () => {
        expect(findingReviewRefusal('APPROVE', prepared, actor(B))).toBeNull();
        expect(findingReviewRefusal('APPROVE', prepared, actor(B, false))).toBe('NO_FIELDWORK');
        expect(findingReviewRefusal('PREPARE', finding({ reviewState: null }), actor(A))).toBe('NOT_ON_REVIEW_TRACK');
    });
});

describe('the text', () => {
    const editor = (userId: string, editsFindings: boolean, holdsFieldworkKey: boolean) => ({
        userId,
        editsFindings,
        holdsFieldworkKey,
    });

    it('is frozen once prepared or reviewed', () => {
        expect(isFindingTextFrozen('DRAFT')).toBe(false);
        expect(isFindingTextFrozen(null)).toBe(false);
        expect(isFindingTextFrozen('PREPARED')).toBe(true);
        expect(isFindingTextFrozen('REVIEWED')).toBe(true);
    });

    it('the Auditor changes only the text of findings it raised', () => {
        expect(findingTextRefusal({ reviewState: 'DRAFT', raisedByUserId: A }, editor(A, false, true))).toBeNull();
        expect(findingTextRefusal({ reviewState: 'DRAFT', raisedByUserId: A }, editor(B, false, true))).toBe('NOT_FINDING_RAISER');
        expect(findingTextRefusal({ reviewState: 'DRAFT', raisedByUserId: null }, editor(A, false, true))).toBe('NOT_FINDING_RAISER');
        expect(findingTextRefusal({ reviewState: 'DRAFT', raisedByUserId: A }, editor(A, false, false))).toBe('NO_PERMISSION');
    });

    it('a register editor changes any finding’s text, and nobody a frozen one', () => {
        expect(findingTextRefusal({ reviewState: 'DRAFT', raisedByUserId: A }, editor(B, true, false))).toBeNull();
        expect(findingTextRefusal({ reviewState: 'PREPARED', raisedByUserId: A }, editor(B, true, false))).toBe('FINDING_TEXT_FROZEN');
        expect(findingTextRefusal({ reviewState: 'REVIEWED', raisedByUserId: A }, editor(A, false, true))).toBe('FINDING_TEXT_FROZEN');
    });
});
