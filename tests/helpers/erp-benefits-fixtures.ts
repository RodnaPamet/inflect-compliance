/**
 * An employer who files certificates to НОИ (Inflect Business P24.2): one
 * book, the people who prepare, approve and sign, and synthetic employees with
 * everything a certificate is worked out from. Filing itself belongs to the
 * shared attempts, so `file` writes their rows the way those guards ask.
 */
import { randomUUID } from 'crypto';
import { Role, type PrismaClient } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { recordAbsence } from '@/app-layer/usecases/erp/hr/absences';
import { approveNoiCertificate, prepareNoiCertificate, submitNoiCertificate } from '@/app-layer/usecases/erp/hr/benefits/certificates';
import { saveBenefitDetails } from '@/app-layer/usecases/erp/hr/benefits/details';
import { recordBenefitDocument } from '@/app-layer/usecases/erp/hr/benefits/documents';
import { activateNoiMandate, requestNoiMandate } from '@/app-layer/usecases/erp/hr/benefits/mandates';
import { settleCertificateInTx, type SettledCertificate } from '@/app-layer/usecases/erp/hr/benefits/settle';
import { runInTenantContext } from '@/lib/db-context';
import type { ApplicationDetails, BenefitAccount, ServiceStatement, SickNoteDetails } from '@/lib/erp/benefits/contract';
import type { BenefitCertificateView, BenefitDocumentRow, PrepareCertificateInput, RecordDocumentInput } from '@/lib/erp/benefits/wire';
import { hashForLookup } from '@/lib/security/encryption';
import { openHrWorkspace, type HrWorkspace } from './erp-hr-fixtures';
import { egnOf } from './erp-hr-routes';
import { IBAN } from './erp-payroll-fixtures';

/** The day everything here is done on: a note of 31 July was handed over that morning. */
export const NOW = new Date('2026-08-03T09:00:00.000Z');
export const at = (day: string) => new Date(`${day}T09:00:00.000Z`);

export interface Insured { readonly id: string; readonly name: string; readonly employeeId: string; readonly egn: string }

export const MET: ServiceStatement = {
    sixMonths: 'MET', sixMonthsReachedOn: null, twelveMonths: 'MET', twelveMonthsReachedOn: null, evidenceReference: 'SYN-SERVICE-BOOK',
};
export const ACCOUNT: BenefitAccount = { iban: IBAN, bic: 'BNBGBGSD', bank: 'Synthetic Bank', declaredOn: '2026-07-31', filedBeforeOn: null };
export const LIVES = {
    address: '1 Synthetic Street', postcode: '1000', municipality: 'Sofia', district: 'Sofia city', phone: null, contactEmail: null, insuredCode: '01',
};

let numbers = 0;
/** Two calendar weeks across the end of July, unless said otherwise. */
export const sickNote = (over: Partial<SickNoteDetails> = {}): SickNoteDetails => ({
    form: 'SICK_NOTE', number: `E2026${String((numbers += 1)).padStart(7, '0')}`, reason: 'GENERAL_SICKNESS', issuedOn: '2026-07-31',
    leaveFrom: '2026-07-27', leaveTo: '2026-08-07', continuation: 'FIRST', continuesNumber: null, logNumber: 'IN-SYN-17', ...over,
});
export const application = (over: Partial<ApplicationDetails> = {}): ApplicationDetails => ({
    form: 'ANNEX_2', legalBasis: 'Synthetic basis, article 50', capacity: 'mother', startsOn: '2026-07-20', leaveFrom: '2026-07-20', leaveTo: '2026-12-01',
    leaveOrder: { number: 'ORD-SYN-3', signedOn: '2026-07-17' },
    child: { fullName: 'Synthetic Child', bornOn: '2026-07-19', identifier: null, order: 1, bornTogether: 1, birthCertificate: 'SYN-BC-1' }, logNumber: 'IN-SYN-18', ...over,
});

export interface BenefitShop {
    readonly ws: HrWorkspace;
    readonly preparer: RequestContext;
    readonly approver: RequestContext;
    /** Named by the live mandate; prepares and approves nothing here. */
    readonly signer: RequestContext;
    /** Keeps employment records and holds no medical key. */
    readonly hr: RequestContext;
    readonly mandateId: string;
    person(name: string, options?: { accountUserId?: string; account?: BenefitAccount | null; details?: boolean }): Promise<Insured>;
    /** An approved sickness absence. */
    sick(person: Insured, startsOn?: string, endsOn?: string): Promise<string>;
    /** A document, linked to an absence of the same days when it is a note. */
    paper(person: Insured, over?: Partial<RecordDocumentInput>, now?: Date): Promise<BenefitDocumentRow>;
    prepare(document: Pick<BenefitDocumentRow, 'id' | 'version'>, more?: Partial<PrepareCertificateInput>, now?: Date): Promise<BenefitCertificateView>;
    /** Prepare, submit and approve. */
    approved(document: Pick<BenefitDocumentRow, 'id' | 'version'>, more?: Partial<PrepareCertificateInput>, now?: Date): Promise<BenefitCertificateView>;
    /** File an approved certificate and record what НОИ answered. */
    file(certificate: Pick<BenefitCertificateView, 'id'>, answer: { outcome: 'ACCEPTED' | 'REJECTED'; codes?: string[] }, now?: Date): Promise<SettledCertificate>;
    close(): Promise<void>;
}

let serial = 100;

export async function openBenefitShop(prisma: PrismaClient, label: string): Promise<BenefitShop> {
    const ws = await openHrWorkspace(prisma, label);
    const { tenantId, bookId } = ws;
    const preparerId = await ws.addMember('preparer', Role.OWNER, ['erp.medical_view', 'erp.bank_view']);
    const preparer = await ws.ctxOf(preparerId);
    const approver = await ws.ctxOf(await ws.addMember('approver', Role.ADMIN, ['erp.medical_view']));
    const signerId = await ws.addMember('signer', Role.ADMIN, ['erp.medical_view']);
    const signer = await ws.ctxOf(signerId);
    const hr = await ws.ctxOf(await ws.addMember('hr', Role.ADMIN));
    const asked = await requestNoiMandate(preparer, {
        bookId, signerUserId: signerId, evidenceReference: 'SYN-ANNEX-13', evidenceSha256: '1'.repeat(64), validFrom: '2026-01-01', commandId: randomUUID(),
    }, NOW);
    await activateNoiMandate(approver, asked.id, { expectedVersion: 1 }, NOW);

    const shop: BenefitShop = {
        ws, preparer, approver, signer, hr, mandateId: asked.id,
        async person(name, { accountUserId, account = ACCOUNT, details = true } = {}) {
            const employeeId = await ws.addEmployee(name);
            const { id } = await ws.employ({ employeeId, startOn: '2026-01-05', accountUserId });
            const egn = egnOf((serial += 1));
            await prisma.erpEmployeeStatutoryRecord.create({
                data: {
                    tenantId, employeeId, statutoryName: name, identifierKind: 'EGN', personalIdentifier: egn,
                    personalIdentifierHash: hashForLookup(`${tenantId}:${egn}`), createdByUserId: preparerId, updatedByUserId: preparerId,
                },
            });
            if (details) await saveBenefitDetails(preparer, id, { ...LIVES, expectedVersion: null, account });
            return { id, name, employeeId, egn };
        },
        async sick(person, startsOn = '2026-07-27', endsOn = '2026-08-07') {
            return (await recordAbsence(preparer, { employmentId: person.id, absenceKind: 'SICKNESS', startsOn, endsOn, commandId: randomUUID() }, NOW)).id;
        },
        async paper(person, over = {}, now = NOW) {
            const details = over.details ?? sickNote();
            const absenceId = details.form === 'SICK_NOTE' && over.absenceId === undefined ? await shop.sick(person, details.leaveFrom, details.leaveTo) : (over.absenceId ?? null);
            return recordBenefitDocument(preparer, {
                employmentId: person.id, presentedOn: '2026-08-03', service: MET, commandId: randomUUID(), ...over, details, absenceId,
            }, now);
        },
        prepare: (d, more = {}, now = NOW) => prepareNoiCertificate(preparer, d.id, { expectedVersion: d.version, commandId: randomUUID(), ...more }, now),
        async approved(d, more = {}, now = NOW) {
            const made = await shop.prepare(d, more, now);
            const sent = await submitNoiCertificate(preparer, made.id, { expectedVersion: made.version }, now);
            return approveNoiCertificate(approver, made.id, { expectedVersion: sent.version, contentHash: made.contentHash, acceptedWarnings: made.warnings }, now);
        },
        async file(certificate, { outcome, codes = [] }, now = NOW) {
            const c = await prisma.erpNoiCertificate.findUniqueOrThrow({ where: { id: certificate.id } });
            const incomingNumber = `SYN-IN-${randomUUID().slice(0, 8)}`;
            return runInTenantContext(signer, async (db) => {
                const a = await db.erpDeclarationAttempt.create({
                    data: {
                        tenantId, bookId, attemptService: c.annex === 'ANNEX_9' ? 'NOI_ANNEX_9' : 'NOI_ANNEX_10', certificateId: c.id, attemptNo: 1, attemptStatus: 'READY',
                        contentHash: c.contentHash, adapterCode: 'SYNTHETIC', attemptChannel: 'PORTAL_HANDOFF', ownerUserId: signerId, authorityId: asked.id,
                        commandId: randomUUID(), commandHash: '2'.repeat(64), createdByUserId: signerId,
                    },
                });
                const steps = [
                    ['HANDED_OFF', 'READY', 'DISPATCHING', { dispatchedAt: now, dispatchedByUserId: signerId }],
                    ['RECEIPT', 'DISPATCHING', 'RECEIVED', { incomingNumber, receivedAt: now }],
                    [outcome, 'RECEIVED', outcome, { settledAt: now }],
                ] as const;
                for (const [n, [eventKind, fromStatus, toStatus, data]] of steps.entries()) {
                    await db.erpDeclarationAttemptEvent.create({
                        data: {
                            tenantId, attemptId: a.id, attemptVersion: n + 2, eventKind, fromStatus, toStatus, occurredAt: now, acquisition: 'PORTAL',
                            incomingNumber: n > 0 ? incomingNumber : null, noticeSha256: n === 2 ? '3'.repeat(64) : null, outcomeCodes: codes,
                            ownerUserId: signerId, recordedByUserId: signerId, commandId: randomUUID(), commandHash: '4'.repeat(64),
                        },
                    });
                    await db.erpDeclarationAttempt.update({ where: { id: a.id }, data: { ...data, attemptStatus: toStatus, version: n + 2 } });
                }
                return settleCertificateInTx(db, signer, c.id, { outcome, codes, incomingNumber: outcome === 'ACCEPTED' ? incomingNumber : null, decidedAt: now });
            });
        },
        async close() {
            const mine = { where: { tenantId } };
            await prisma.erpDeclarationAttemptEvent.deleteMany(mine);
            await prisma.erpDeclarationAttempt.deleteMany(mine);
            await prisma.erpNoiCertificate.deleteMany(mine);
            await prisma.erpSickDocument.deleteMany(mine);
            await prisma.erpNoiMandate.deleteMany(mine);
            await prisma.erpInsuredPersonDetail.deleteMany(mine);
            await ws.cleanup();
        },
    };
    return shop;
}
