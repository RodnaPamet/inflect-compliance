/**
 * What a sick note or a benefit application must say before ERP keeps it, and
 * how its row and its certificate's row are read (Inflect Business P24.2).
 * Synthetic data; the database half is in the erp-benefit integration suites.
 */
import { certificateViewInTx, readCertificateInTx, type CertificateRow } from '@/app-layer/usecases/erp/hr/benefits/certificate-records';
import { cleanDetails, cleanPresentedOn, cleanService } from '@/app-layer/usecases/erp/hr/benefits/document-input';
import { documentOf, documentRow, lacksService, readDocumentInTx } from '@/app-layer/usecases/erp/hr/benefits/document-records';
import { asBenefitRefusal, benefitDigest, mayBenefits, optionalText, requireText } from '@/app-layer/usecases/erp/hr/benefits/gate';
import { accountDigest, readBenefitDetailsInTx } from '@/app-layer/usecases/erp/hr/benefits/sources';
import type { RequestContext } from '@/app-layer/types';
import type { ApplicationDetails, ChildDetails, ServiceStatement, SickNoteDetails } from '@/lib/erp/benefits/contract';
import type { PrismaTx } from '@/lib/db-context';
import { AppError, NotFoundError } from '@/lib/errors/types';
import { makeRequestContext } from '../../../helpers/make-context';

const SOFIA = 'Europe/Sofia';
const NOW = new Date('2026-08-03T09:00:00.000Z');
const day = (d: string) => new Date(`${d}T00:00:00.000Z`);
const fakeDb = (delegates: Record<string, unknown>) => delegates as unknown as PrismaTx;

const note = (over: Partial<SickNoteDetails> = {}): SickNoteDetails => ({
    form: 'SICK_NOTE', number: 'E20260000001', reason: 'GENERAL_SICKNESS', issuedOn: '2026-07-31', leaveFrom: '2026-07-27', leaveTo: '2026-08-07',
    continuation: 'FIRST', continuesNumber: null, logNumber: 'IN-SYN-1', ...over,
});
const KNOWN_CHILD: ChildDetails = {
    fullName: 'Synthetic Child', bornOn: '2026-07-19', identifier: null, birthCertificate: { number: 'SYN-BC-1', issuedOn: '2026-07-20' }, mother: { fullName: 'Synthetic Mother', identifier: null }, father: null,
};
const application = (over: Partial<ApplicationDetails> = {}): ApplicationDetails => ({
    form: 'ANNEX_2', capacity: 1, leaveReason: 1, leaveFrom: '2026-07-20', leaveTo: '2026-12-01', leaveOrder: null, dischargedOn: null, adoption: null,
    children: [KNOWN_CHILD], logNumber: 'IN-SYN-2', ...over,
});

/** The field or the reason a refusal names. */
const refusal = (act: () => unknown): unknown => {
    try {
        act();
    } catch (err) {
        if (!(err instanceof AppError)) throw err;
        const { field, reason } = (err.details ?? {}) as { field?: string; reason?: string };
        return field ?? reason;
    }
    return null;
};

describe('a sick note as somebody typed it', () => {
    it('is kept with its number as the note prints it', () => {
        expect(cleanDetails(note({ number: '\u04152026 000 0001' }))).toEqual(note());
    });

    it.each<[string, Partial<SickNoteDetails>, string]>([
        ['a number of another shape', { number: '20260000001' }, 'number'],
        ['a first note that continues another', { continuesNumber: 'E20260000002' }, 'continuesNumber'],
        ['a note that continues itself', { continuation: 'CONTINUATION', continuesNumber: 'E20260000001' }, 'continuesNumber'],
        ['dates the wrong way round', { leaveTo: '2026-07-26' }, 'leaveTo'],
        ['a leave of more than a year', { leaveTo: '2027-07-28' }, 'leaveTo'],
        ['no log number', { logNumber: '  ' }, 'logNumber'],
    ])('is refused with %s', (_what, over, field) => {
        expect(refusal(() => cleanDetails(note(over)))).toBe(field);
    });

    it('is refused by name when ERP does not certify its reason', () => {
        expect(refusal(() => cleanDetails(note({ reason: 'MATERNITY' as never })))).toBe('ERP_BENEFIT_MATERNITY_NOT_OFFERED');
        expect(refusal(() => cleanDetails(application({ form: 'ANNEX_11' as never })))).toBe('ERP_BENEFIT_SELF_INSURED_NOT_OFFERED');
    });

    it('is handed over between the day it was issued and today', () => {
        expect(cleanPresentedOn('2026-08-03', note(), SOFIA, NOW)).toBe('2026-08-03');
        expect(refusal(() => cleanPresentedOn('2026-08-04', note(), SOFIA, NOW))).toBe('presentedOn');
        expect(refusal(() => cleanPresentedOn('2026-07-30', note(), SOFIA, NOW))).toBe('presentedOn');
    });
});

describe('a benefit application as somebody typed it', () => {
    it('keeps no markup and no empty identifier', () => {
        const typed = { ...KNOWN_CHILD, fullName: 'Synthetic <b>Child</b>', identifier: ' ' };
        expect(cleanDetails(application({ children: [typed] }))).toEqual(application());
    });

    const child = (over: Partial<ChildDetails>) => application({ children: [{ ...KNOWN_CHILD, ...over }] });
    it.each<[string, ApplicationDetails, string]>([
        ['an identifier that does not check out', child({ identifier: '1234567890' }), 'children.0.identifier'],
        ['a child born after the leave began', child({ bornOn: '2026-07-21' }), 'children.0.bornOn'],
        ['a birth certificate older than the child', child({ birthCertificate: { number: '1', issuedOn: '2026-07-18' } }), 'children.0.birthCertificate.issuedOn'],
        ['no ЕГН and no birth certificate', child({ birthCertificate: null }), 'children.0.birthCertificate.number'],
        ['no ЕГН and no parent', child({ mother: null }), 'children.0.mother.fullName'],
        ['nobody to care for', application({ children: [] }), 'children'],
        ['a father asking for a mother’s benefit before birth', application({ form: 'ANNEX_3', capacity: 1 }), 'capacity'],
        ['a leave another provision grants', application({ leaveReason: 5 }), 'leaveReason'],
        ['an adoption without its days', application({ form: 'ANNEX_5', capacity: 10, leaveReason: 8 }), 'adoption.handedOverOn'],
        ['a father’s leave before the child left the hospital', application({ form: 'ANNEX_3', capacity: 2, leaveReason: 3, dischargedOn: '2026-07-21' }), 'dischargedOn'],
    ])('is refused with %s', (_what, details, field) => {
        expect(refusal(() => cleanDetails(details))).toBe(field);
    });

    it('takes no birth certificate of a child with an ЕГН, and no provision for a leave not used', () => {
        expect(cleanDetails(child({ identifier: '7501010010' }))).toMatchObject({ children: [{ birthCertificate: null, mother: null }] });
        expect(cleanDetails(application({ form: 'ANNEX_8', leaveOrder: { number: '1', signedOn: '2026-07-01' } }))).toMatchObject({ leaveReason: null, leaveOrder: null });
    });
});

it('says no day on which service was reached where none is asked for', () => {
    const s: ServiceStatement = { sixMonths: 'NOT_REQUIRED', sixMonthsReachedOn: null, twelveMonths: 'MET', twelveMonthsReachedOn: '2026-01-02', evidenceReference: 'SYN-BOOK' };
    expect(cleanService(s)).toEqual(s);
    expect(refusal(() => cleanService({ ...s, sixMonthsReachedOn: '2026-01-02' }))).toBe('sixMonthsReachedOn');
});

describe('the gate', () => {
    const withKeys = (manage: boolean, medical: boolean): RequestContext => {
        const base = makeRequestContext('ADMIN');
        return { ...base, appPermissions: { ...base.appPermissions, erp: { ...base.appPermissions.erp, medical_view: medical }, erp_hr: { ...base.appPermissions.erp_hr, manage } } };
    };

    it('offers a change only to somebody holding both keys, in person', () => {
        expect([withKeys(true, true), withKeys(true, false), withKeys(false, true)].map((c) => mayBenefits(c, 'manage'))).toEqual([true, false, false]);
        expect(mayBenefits({ ...withKeys(true, true), apiKeyId: 'key-1' }, 'manage')).toBe(false);
    });

    it('names a guard\'s refusal and leaves every other error alone', async () => {
        const failing = (message: string) => asBenefitRefusal(() => Promise.reject(new Error(message)));
        await expect(failing('ERP_BENEFIT_WRITTEN_ONCE: kept as recorded')).rejects.toMatchObject({ status: 409, details: { reason: 'ERP_BENEFIT_WRITTEN_ONCE' } });
        await expect(failing('connection lost')).rejects.toThrow('connection lost');
    });

    it('digests what is said, under the use it is for', () => {
        expect(benefitDigest('content', { b: 1, a: undefined, c: day('2026-08-03') })).toBe(benefitDigest('content', { c: '2026-08-03T00:00:00.000Z', b: 1 }));
        expect(accountDigest('BG00')).toBe(benefitDigest('account', 'BG00'));
        expect(accountDigest('BG00')).not.toBe(benefitDigest('key', 'BG00'));
    });

    it('takes one line of plain text within its bounds', () => {
        expect(requireText(' a <i>line</i>\n of text ', 'x', 1, 20)).toBe('a line of text');
        expect(refusal(() => requireText('<b></b>', 'x', 1, 20))).toBe('x');
        expect(optionalText('  ', 'x', 5)).toBeNull();
        expect(refusal(() => optionalText('longer', 'x', 5))).toBe('x');
    });
});

type StoredDocument = Parameters<typeof documentOf>[0];
const stored = (over: Partial<StoredDocument> = {}, details: SickNoteDetails | ApplicationDetails = note()): StoredDocument => ({
    id: 'doc', bookId: 'book', employmentId: 'emp', absenceId: null, documentKind: 'SICK_NOTE', documentStatus: 'RECORDED', presentedOn: day('2026-07-31'), dueOn: day('2026-08-10'),
    sickDocumentDetails: JSON.stringify(details), sickDocumentHash: 'h', insuredServiceStatement: null, serviceStatedByUserId: null, serviceStatedAt: null, sickHoldReference: null,
    heldByUserId: null, heldAt: null, releasedByUserId: null, releasedAt: null, withdrawalCode: null, withdrawnByUserId: null, changes: [], recordedByUserId: 'u', commandId: 'c', commandHash: 'ch',
    version: 1, createdAt: NOW, employment: { id: 'emp', employeeId: 'person', employmentNumber: 'E-1', timeZone: SOFIA }, certificates: [], ...over,
});
const certificate = (over: Partial<StoredDocument['certificates'][number]> = {}): StoredDocument['certificates'][number] => ({
    id: 'cert', annex: 'ANNEX_9', recordCode: 'PRESENT', sequence: 1, certificateStatus: 'APPROVED', certificateResult: 'PENDING', dueOn: day('2026-08-10'), refileDueDay: null,
    keyHash: 'k', contentHash: 'c', changeId: null, acceptedReference: null, attempts: [], ...over,
});
const rowOf = (d: StoredDocument, now = NOW) => documentRow(documentOf(d), 'Synthetic Person', now);

describe('a document in the list', () => {
    it('says what it still needs, and never what the paper says', () => {
        const row = rowOf(stored());
        expect(row).toMatchObject({ state: 'TO_PREPARE', dueOn: '2026-08-10', overdue: false, needsAbsence: true, needsService: true, certificate: null });
        expect(JSON.stringify(row)).not.toMatch(/E20260000001|GENERAL_SICKNESS/);
    });

    it('is late from the day after it was due', () => {
        expect(rowOf(stored(), new Date('2026-08-10T12:00:00.000Z')).overdue).toBe(false);
        expect(rowOf(stored(), new Date('2026-08-11T12:00:00.000Z')).overdue).toBe(true);
    });

    it('waits for an answer only once the filing has left, and is not late once it has a number', () => {
        const filed = (attemptStatus: string) => rowOf(stored({ certificates: [certificate({ attempts: [{ attemptStatus }] })] }), new Date('2026-08-11T12:00:00.000Z'));
        expect(filed('READY')).toMatchObject({ state: 'TO_FILE', received: false, overdue: true });
        expect(filed('UNKNOWN')).toMatchObject({ state: 'AWAITING_ANSWER', received: false, overdue: true });
        expect(filed('RECEIVED')).toMatchObject({ state: 'AWAITING_ANSWER', received: true, overdue: false });
    });

    it('is due again on the day the refusal set', () => {
        const returned = certificate({ certificateResult: 'RETURNED', refileDueDay: day('2026-08-20'), attempts: [{ attemptStatus: 'REJECTED' }] });
        expect(rowOf(stored({ certificates: [returned] }))).toMatchObject({ state: 'RETURNED', dueOn: '2026-08-20' });
    });

    it('awaits an answer only once its certificate was filed', () => {
        expect(rowOf(stored({ certificates: [certificate()] })).state).toBe('TO_FILE');
        expect(rowOf(stored({ certificates: [certificate({ attempts: [{ attemptStatus: 'UNKNOWN' }] })] })).state).toBe('AWAITING_ANSWER');
    });

    it('asks for no service after an accident at work', () => {
        expect(lacksService(documentOf(stored({}, note({ reason: 'WORK_ACCIDENT' }))))).toBe(false);
        expect(lacksService(documentOf(stored({ documentKind: 'BENEFIT_APPLICATION' }, application())))).toBe(true);
    });
});

describe('one read', () => {
    const ctx = makeRequestContext('ADMIN');

    it('is a 404 for what the caller may not open, and leaves a restricted employment out of the question', async () => {
        const findFirst = jest.fn().mockResolvedValue(null);
        const db = fakeDb({ erpSickDocument: { findFirst }, erpNoiCertificate: { findFirst } });
        await expect(readDocumentInTx(db, ctx, 'doc')).rejects.toBeInstanceOf(NotFoundError);
        await expect(readCertificateInTx(db, ctx, 'cert')).rejects.toBeInstanceOf(NotFoundError);
        for (const [asked] of findFirst.mock.calls) expect(asked.where).toMatchObject({ tenantId: ctx.tenantId, employment: { restrictedAt: null } });
        expect(findFirst).toHaveBeenCalledTimes(2);
    });

    it('opens what a person declared for benefits, or says there is nothing', async () => {
        const row = { id: 'd', version: 3, detailHash: 'h', insuredDetails: '{"insuredCode":"01"}' };
        const findFirst = jest.fn().mockResolvedValueOnce(row).mockResolvedValueOnce(null);
        const db = fakeDb({ erpInsuredPersonDetail: { findFirst } });
        await expect(readBenefitDetailsInTx(db, 't', 'emp')).resolves.toEqual({ id: 'd', version: 3, detailHash: 'h', details: { insuredCode: '01' } });
        await expect(readBenefitDetailsInTx(db, 't', 'emp')).resolves.toBeNull();
    });
});

it('offers approval of a certificate to somebody who neither prepared nor submitted it, and never to its subject', async () => {
    const base = makeRequestContext('ADMIN', { userId: 'reader' });
    const ctx: RequestContext = {
        ...base, appPermissions: { ...base.appPermissions, erp: { ...base.appPermissions.erp, medical_view: true }, erp_hr: { ...base.appPermissions.erp_hr, manage: true, approve: true } },
    };
    const row = {
        id: 'cert', bookId: 'book', employmentId: 'emp', documentId: 'doc', annex: 'ANNEX_9', recordCode: 'PRESENT', sequence: 1, contentHash: 'c', warningCodes: [], acceptedWarnings: [],
        dueOn: day('2026-08-10'), certificateStatus: 'PENDING_APPROVAL', preparedByUserId: 'other', submittedByUserId: 'other', decidedByUserId: null, discardCode: null,
        certificateResult: 'PENDING', resultCodes: [], acceptedReference: null, refileDueDay: null, version: 2, createdAt: NOW, attempts: [],
        employment: { employeeId: 'person', employmentNumber: 'E-1' },
    } as unknown as CertificateRow;
    let own: Array<{ id: string; employeeId: string }> = [];
    const none = { findMany: async () => [], findFirst: async () => null, count: async () => 0 };
    const owned = { ...none, findMany: async () => own };
    const db = fakeDb(new Proxy({}, { get: (_t, name) => (name === 'erpEmployment' ? owned : none) }));
    const can = async (over: Partial<CertificateRow> = {}) => (await certificateViewInTx(db, ctx, { ...row, ...over }, NOW)).can;

    await expect(can()).resolves.toEqual({ submit: false, approve: true, discard: true, readContent: false });
    await expect(can({ submittedByUserId: 'reader' })).resolves.toMatchObject({ approve: false });
    await expect(can({ attempts: [{ id: 'a' }] })).resolves.toMatchObject({ discard: false });
    own = [{ id: 'emp', employeeId: 'person' }];
    await expect(can()).resolves.toEqual({ submit: false, approve: false, discard: false, readContent: false });
});
