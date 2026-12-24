/**
 * Pure helpers for ERP's second approver (Inflect Business P16.H): the wire
 * shape the settings read answers. No React, so it is unit-tested on its own.
 */
export interface CorrectionApproval {
    /** Whether corrections take a second approver. Once true, always true. */
    required: boolean;
    turnedOnAt: string | null;
    /** Active members who can approve, and how many the setting needs to work for all of them. */
    approvers: number;
    approversWanted: number;
}

/** A server view (dates as `Date`) as the route answers it (dates as text). */
export function correctionApprovalOf(view: Omit<CorrectionApproval, 'turnedOnAt'> & { turnedOnAt: Date | string | null }): CorrectionApproval {
    return {
        required: view.required,
        turnedOnAt: view.turnedOnAt instanceof Date ? view.turnedOnAt.toISOString() : view.turnedOnAt,
        approvers: view.approvers,
        approversWanted: view.approversWanted,
    };
}

/** Whether too few people can approve for two approvals to be found every time. */
export function tooFewApprovers(view: CorrectionApproval): boolean {
    return view.approvers < view.approversWanted;
}
