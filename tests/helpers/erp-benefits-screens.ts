/** Synthetic benefit documents, certificates, mandates and filings for the rendered tests (Inflect Business P24.2). */
import type { AttemptView } from '@/app-layer/usecases/erp/hr/declarations/attempt-support';
import type { BenefitCertificateView, BenefitDocumentDetail, BenefitDocumentRow, CertificateSummary, NoiMandateView } from '@/lib/erp/benefits/wire';

export const HASH = 'c'.repeat(64);
export const EVIDENCE = 'e'.repeat(64);
export const PERSON = { employmentId: 'e-1', employmentNumber: 'HR-0001', name: 'Mila Georgieva' };

export function certificateSummary(over: Partial<CertificateSummary> = {}): CertificateSummary {
    return { id: 'c-1', annex: 'ANNEX_9', recordCode: 'PRESENT', sequence: 1, status: 'DRAFT', result: 'PENDING', dueOn: '2026-08-10', refileDueOn: null, ...over };
}

export function documentRow(over: Partial<BenefitDocumentRow> = {}): BenefitDocumentRow {
    return {
        id: 'd-1', bookId: 'b-1', person: PERSON, documentKind: 'SICK_NOTE', documentStatus: 'RECORDED', presentedOn: '2026-07-20', dueOn: '2026-08-10', fileBy: '2026-08-10',
        state: 'TO_PREPARE', received: false, overdue: false, needsAbsence: false, needsService: false, certificate: null, changeDueOn: null, changeOverdue: false, version: 3, ...over,
    } as BenefitDocumentRow;
}

export const NOTHING: BenefitDocumentDetail['can'] = { change: false, hold: false, release: false, withdraw: false, prepare: false, restate: false, recordChange: false };

export function documentDetail(over: Partial<BenefitDocumentDetail> = {}): BenefitDocumentDetail {
    return {
        ...documentRow(),
        details: {
            form: 'SICK_NOTE', number: 'E20261234567', reason: 'GENERAL_SICKNESS', issuedOn: '2026-07-13', leaveFrom: '2026-07-13', leaveTo: '2026-07-17',
            continuation: 'FIRST', continuesNumber: null, logNumber: '12',
        },
        absence: { id: 'a-1', from: '2026-07-13', to: '2026-07-17', status: 'APPROVED' },
        service: { sixMonths: 'MET', sixMonthsReachedOn: null, twelveMonths: 'MET', twelveMonthsReachedOn: null, evidenceReference: 'File 3', statedByName: 'Petya Ivanova', statedAt: '2026-07-20T09:00:00.000Z' },
        hold: null, withdrawalCode: null, keepUntil: '2076-07-20', lastCorrectionOn: '2026-10-20', next: { code: 'PRESENT', why: 'FIRST' }, problems: [], warnings: [],
        certificates: [], changes: [], toReport: [], endedFrom: null, absencesToLink: [], can: NOTHING, ...over,
    } as BenefitDocumentDetail;
}

export function certificateView(over: Partial<BenefitCertificateView> = {}): BenefitCertificateView {
    return {
        ...certificateSummary(), bookId: 'b-1', documentId: 'd-1', changeId: null, person: PERSON, warnings: [], acceptedWarnings: [], contentHash: HASH, preparedByName: 'Petya Ivanova',
        submittedByName: null, decidedByName: null, discardCode: null, resultCodes: [], acceptedReference: null, createdAt: '2026-07-20T09:00:00.000Z', version: 2,
        can: { submit: false, approve: false, discard: false, readContent: false }, ...over,
    };
}

export function mandateView(over: Partial<NoiMandateView> = {}): NoiMandateView {
    return {
        id: 'm-1', bookId: 'b-1', signerUserId: 'u-signer', signerName: 'Ivan Petrov', evidenceReference: 'Mandate 7 of 1 July', evidenceSha256: EVIDENCE, validFrom: '2026-07-01',
        validTo: null, state: 'LIVE', requestedByName: 'Petya Ivanova', activatedByName: 'Elena Dimova', revocationCode: null, version: 2, can: { activate: false, revoke: false }, ...over,
    };
}

export function attemptOf(over: Partial<AttemptView> = {}): AttemptView {
    return {
        id: 't-1', bookId: 'b-1', service: 'NOI_BENEFIT_CERTIFICATE', declarationId: null, certificateId: 'c-1', attemptNo: 1, status: 'READY', contentHash: HASH, ownerUserId: 'u-hr', authorityId: 'm-1',
        dispatchedAt: null, incomingNumber: null, receivedAt: null, settledAt: null, refileDueOn: null, protocols: [], nextStep: null, waitingSince: null,
        notSentCodes: ['CANCELLED_BEFORE_HANDOFF'], version: 4, ...over,
    } as unknown as AttemptView;
}
