/**
 * ERP's second approver (Inflect Business P16.H): the body that turns it on
 * and the page's wire shape.
 */
import { ErpCorrectionApprovalBody } from '@/app-layer/schemas/erp/routing.schemas';
import { correctionApprovalOf, tooFewApprovers } from '@/app/t/[tenantSlug]/(app)/admin/erp/correction-approval-ui';

describe('turning the second approver on', () => {
    test('the body states that it is permanent, and nothing turns it off', () => {
        expect(ErpCorrectionApprovalBody.safeParse({ permanent: true }).success).toBe(true);
        for (const body of [{}, { permanent: false }, { permanent: true, required: false }, { required: false }]) {
            expect(ErpCorrectionApprovalBody.safeParse(body).success).toBe(false);
        }
    });

    test('the view crosses as text and leaves out who turned it on', () => {
        const view = { required: true, turnedOnAt: new Date('2026-12-22T09:00:00Z'), turnedOnByUserId: 'u1', approvers: 3, approversWanted: 3 };
        expect(correctionApprovalOf(view)).toEqual({ required: true, turnedOnAt: '2026-12-22T09:00:00.000Z', approvers: 3, approversWanted: 3 });
        expect(tooFewApprovers(correctionApprovalOf(view))).toBe(false);
        expect(tooFewApprovers(correctionApprovalOf({ ...view, approvers: 2 }))).toBe(true);
    });
});
