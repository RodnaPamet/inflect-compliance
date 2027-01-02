/**
 * Made-up declarations for the rendered tests of their screens (Inflect
 * Business P24). They stand on the API double and the messages of the payroll
 * tests; only the records are theirs.
 */
import type { DeclarationDetail, DeclarationSummary, MonthReconciliation } from '@/app-layer/usecases/erp/hr/declarations/views';
import type { DeclarationPaymentsView } from '@/app-layer/usecases/erp/hr/declarations/payments';
import type { DeclarationDisputeView } from '@/app-layer/usecases/erp/hr/declarations/disputes';

const NOW = '2026-08-12T09:00:00.000Z';
export const MILA = { employmentId: 'e-1', employmentNumber: 'HR-0001', name: 'Mila Georgieva' };
export const IVAN = { employmentId: 'e-2', employmentNumber: 'HR-0002', name: 'Ivan Petrov' };
export const BOOKS = [{ id: 'b-1', code: 'BG01', name: 'Synthetic Books' }];

export function declarationSummary(over: Partial<DeclarationSummary> = {}): DeclarationSummary {
    return {
        numbered: false, id: 'd-1', bookId: 'b-1', declarationKind: 'CONTRIBUTIONS', periodLabel: '2026-07', sequence: 1, status: 'DRAFT', outcome: null, settledAt: null, dueOn: '2026-08-25',
        recordCount: 2, columnCount: 1, blockerCount: 0, warningCodes: [], preparedAt: NOW, preparedBy: 'Petya Ivanova', submittedBy: null, decidedBy: null, decidedAt: null, version: 3, ...over,
    };
}

export const NO_STEP: DeclarationDetail['can'] = { submit: false, approve: false, discard: false, prepareAttempt: false, handOff: false, record: false, writeFiles: false, prepareAgain: false };

export function attemptOf(over: Partial<DeclarationDetail['attempts'][number]> = {}): DeclarationDetail['attempts'][number] {
    return {
        id: 'at-1', bookId: 'b-1', service: 'NAP_D1', declarationId: 'd-1', certificateId: null, attemptNo: 1, status: 'READY', ownerUserId: 'u-2', ownerName: 'Boyan Kolev', authorityId: 'au-1',
        dispatchedAt: null, incomingNumber: null, receivedAt: null, settledAt: null, refileDueOn: null, protocols: [], nextStep: 'HAND_OFF', waitingSince: NOW, notSentCodes: [], version: 1, ...over,
    } as DeclarationDetail['attempts'][number];
}
/** Both forms at one point of their filing. */
export const bothForms = (over: Partial<DeclarationDetail['attempts'][number]>) => [attemptOf(over), attemptOf({ ...over, id: 'at-6', service: 'NAP_D6' })];

export function declarationOf(over: Partial<DeclarationDetail> = {}): DeclarationDetail {
    return {
        ...declarationSummary(), book: { code: 'BG01', name: 'Synthetic Books' }, contentHash: 'c'.repeat(64), rulesCode: 'BG-2026', sourceRunIds: ['run-1'], increaseBasis: null, permissionReference: null,
        discardCode: null, disputed: false, findings: [],
        records: [
            { ...MILA, id: 'r-1', code: 'INITIAL', result: 'PENDING', resultCodes: [], acceptedReference: null },
            { ...IVAN, id: 'r-2', code: 'INITIAL', result: 'PENDING', resultCodes: [], acceptedReference: null },
        ],
        columns: [{
            id: 'c-1', code: 'REGULAR', paymentCode: '5', month: '2026-07', day: '2026-07-31', amounts: [{ liability: 'STATE_INSURANCE', amount: '512.40' }, { liability: 'HEALTH_INSURANCE', amount: '160.00' }],
            result: 'PENDING', resultCodes: [], acceptedReference: null,
        }],
        attempts: [], files: [], dispatchActive: true, can: NO_STEP, approveBlockedBecause: null, ...over,
    };
}

export function monthOf(over: Partial<MonthReconciliation> = {}): MonthReconciliation {
    return {
        bookId: 'b-1', declarationKind: 'CONTRIBUTIONS', periodLabel: '2026-07', disputed: false, reconciled: false,
        liabilities: [{ liability: 'STATE_INSURANCE', payroll: '512.40', acceptedRecords: '256.20', acceptedColumns: '500.00', difference: '12.40' }],
        people: [
            { ...MILA, state: 'ACCEPTED', acceptedReference: '2200-77', resultCodes: [] },
            { ...IVAN, state: 'REFUSED', acceptedReference: null, resultCodes: ['1207'] },
        ],
        declarations: [declarationSummary({ status: 'APPROVED', outcome: 'PARTLY_ACCEPTED' })], ...over,
    };
}

export function disputeOf(over: Partial<DeclarationDisputeView> = {}): DeclarationDisputeView {
    return {
        id: 'x-1', bookId: 'b-1', declarationKind: 'CONTRIBUTIONS', periodLabel: '2026-07', open: true, openCode: 'FIGURES_DIFFER', openedBy: 'Petya Ivanova', openedAt: NOW, closeCode: null, closedBy: null,
        closedAt: null, note: null, version: 1, can: { close: true }, ...over,
    } as DeclarationDisputeView;
}

export function paymentsOf(over: Partial<DeclarationPaymentsView> = {}): DeclarationPaymentsView {
    return {
        bookId: 'b-1', declarationKind: 'CONTRIBUTIONS', periodLabel: '2026-07', declarationId: 'd-1', sequence: 1, disputed: false, currency: 'EUR', can: { propose: true },
        liabilities: [{
            liability: 'STATE_INSURANCE', outcome: 'TO_PROPOSE', dueOn: '2026-08-25', whole: '512.40', carried: '0.00', paid: '0.00', toPropose: '512.40', overpaid: '0.00', withdrawable: [], obligations: [],
        }],
        ...over,
    };
}
