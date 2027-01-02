/**
 * One workspace with everything the filings keep in it (Inflect Business
 * P24.H): a month filed at НАП and disputed, a sick note filed at НОИ, their
 * protocols, and the amounts to pay of both kinds. The words in `planted`
 * stand nowhere else, so any of them in an answer came from these records.
 */
import type { PrismaClient } from '@prisma/client';
import { recordAbsence } from '@/app-layer/usecases/erp/hr/absences';
import { approveNoiCertificate, prepareNoiCertificate, submitNoiCertificate } from '@/app-layer/usecases/erp/hr/benefits/certificates';
import { saveBenefitDetails } from '@/app-layer/usecases/erp/hr/benefits/details';
import { holdBenefitDocument, recordBenefitDocument, releaseBenefitDocument } from '@/app-layer/usecases/erp/hr/benefits/documents';
import { activateNoiMandate, requestNoiMandate } from '@/app-layer/usecases/erp/hr/benefits/mandates';
import { handOffAttempts, prepareCertificateAttempt } from '@/app-layer/usecases/erp/hr/declarations/attempts';
import { writeDeclarationFile } from '@/app-layer/usecases/erp/hr/declarations/files';
import { readDeclarationEmployer, saveDeclarationEmployer, saveDeclarationName } from '@/app-layer/usecases/erp/hr/declarations/details';
import { closeDeclarationDispute, openDeclarationDispute } from '@/app-layer/usecases/erp/hr/declarations/disputes';
import { keepProtocol, recordReceipt } from '@/app-layer/usecases/erp/hr/declarations/outcomes';
import { proposeDeclarationPayments } from '@/app-layer/usecases/erp/hr/declarations/payments';
import { registerSalaryPayments } from '@/app-layer/usecases/erp/hr/payroll/instruction-payments';
import { hashForLookup } from '@/lib/security/encryption';
import { at, MET, sickNote } from './erp-benefits-fixtures';
import { egnOf } from './erp-hr-routes';
import { payeeIban } from './erp-payment-fixture';
import { cmd, JULY, openFilingShop, type FilingShop } from './erp-declaration-review';
import type { FilingIds } from './erp-declaration-routes';

export const PEOPLE = ['Quillara Boss Vandermeer', 'Brunelo Sick Okonjo', 'Celestia Third Abernath', 'Delphine Fourth Umberto'] as const;
const DAY = at('2026-08-04');

export interface FilingWorld {
    readonly s: FilingShop;
    readonly slug: string;
    readonly ids: FilingIds;
    /** Person two's, whom the note is about. */
    readonly egn: string;
    /** Every word that names a person, an illness, a pay or a paper here. */
    readonly planted: readonly string[];
    close(): Promise<void>;
}

/** `signerUserId` is the person the live НОИ mandate names. */
export async function openFilingWorld(prisma: PrismaClient, label: string, serial: number, signer: (s: FilingShop) => Promise<string>): Promise<FilingWorld> {
    const ibans = PEOPLE.map(() => payeeIban());
    const s = await openFilingShop(prisma, label, PEOPLE, Object.fromEntries(PEOPLE.map((n, i) => [n, { iban: ibans[i] }])));
    const { clerk, approver, tenantId, bookId } = s.w;
    const [, bruno] = s.people;
    const mine = { where: { tenantId } };
    const egn = egnOf(serial);
    const record = await prisma.erpEmployeeStatutoryRecord.findFirstOrThrow({ where: { tenantId, employeeId: bruno.employeeId } });
    await prisma.erpEmployeeStatutoryRecord.update({ where: { id: record.id }, data: { personalIdentifier: egn, personalIdentifierHash: hashForLookup(`${tenantId}:${egn}`), version: record.version + 1 } });
    await saveDeclarationName(clerk, bruno.id, { familyName: 'Okonjovski', initials: 'БС', expectedVersion: null });

    // The month, filed; a dispute of it is closed with a note and another stands open.
    const d = await s.approved(await s.prepare());
    const employer = await readDeclarationEmployer(clerk, bookId);
    await saveDeclarationEmployer(clerk, bookId, {
        activityRow: employer.activityRow ?? '64', expectedVersion: employer.version,
        filing: {
            region: 'София', municipality: 'Столична', city: 'София', postCode: '1000', street: 'ул. Синтетична 1', phone: '02 000 0000', email: 'synthetic@example.test', noiOffice: 21,
            representative: { firstName: 'Синтетична', middleName: 'Тестова', familyName: 'Управителка', position: 'управител' },
        },
    });
    const file = await writeDeclarationFile(clerk, d.id, 'D1');
    const filed = await s.filed(d.id, 'SYN-FILED');
    const attemptId = filed.NAP_D1.id;
    const kept = await keepProtocol(clerk, attemptId, { contentBase64: Buffer.from('protocol naming Brunelo Okonjo zanzibar').toString('base64'), mediaType: 'text/plain' });
    const month = { bookId, declarationKind: 'CONTRIBUTIONS' as const, periodLabel: JULY };
    const authority = await s.w.payee('TAX_AUTHORITY');
    await proposeDeclarationPayments(clerk, d.id, { payeeId: authority, commandId: cmd() });
    const runId = (await prisma.erpPayRun.findFirstOrThrow(mine)).id;
    for (const iban of ibans) await s.w.payee('EMPLOYEE', iban);
    await registerSalaryPayments(clerk, runId, { commandId: cmd() });
    const { dispute: first } = await openDeclarationDispute(clerk, { ...month, openCode: 'FIGURES_DIFFER' });
    await closeDeclarationDispute(approver, first.id, { expectedVersion: first.version, closeCode: 'OPENED_IN_ERROR', note: 'Quarrelsome note about Okonjo' });
    const { dispute } = await openDeclarationDispute(clerk, { ...month, openCode: 'RESULT_UNCLEAR' });

    // The note, its certificate and what НОИ gave for it.
    const signerUserId = await signer(s);
    const signerCtx = await s.w.shop.ws.ctxOf(signerUserId);
    const asked = await requestNoiMandate(clerk, { bookId, signerUserId, evidenceReference: 'SYN-ANNEX-13', evidenceSha256: '1'.repeat(64), validFrom: '2026-01-01', commandId: cmd() }, DAY);
    await activateNoiMandate(approver, asked.id, { expectedVersion: 1 }, DAY);
    const account = { iban: 'BG80BNBG96611020345678', bic: 'BNBGBGSD', bank: 'Wexford Synthetic Bank', declaredOn: '2026-07-31', filedBeforeOn: null };
    await saveBenefitDetails(clerk, bruno.id, { address: '77 Marzipan Street', postcode: '1000', city: 'Sofia', municipality: 'Sofia', district: 'Sofia city', phone: null, contactEmail: null, insuredCode: '01', account, expectedVersion: null });
    const absence = await recordAbsence(clerk, { employmentId: bruno.id, absenceKind: 'SICKNESS', startsOn: '2026-08-03', endsOn: '2026-08-07', commandId: cmd() }, DAY);
    const details = sickNote({ number: `E2026${String(9_000_000 + serial)}`, issuedOn: '2026-08-03', leaveFrom: '2026-08-03', leaveTo: '2026-08-07', logNumber: 'IN-PERIWINKLE-4' });
    let note = await recordBenefitDocument(clerk, { employmentId: bruno.id, presentedOn: '2026-08-04', service: { ...MET, evidenceReference: 'BOOK-TANGERINE' }, commandId: cmd(), details, absenceId: absence.id }, DAY);
    note = await holdBenefitDocument(clerk, note.id, { expectedVersion: note.version, reference: 'CASE-MARMALADE' }, DAY);
    note = await releaseBenefitDocument(clerk, note.id, { expectedVersion: note.version }, DAY);
    const made = await prepareNoiCertificate(clerk, note.id, { expectedVersion: note.version, commandId: cmd(), instructionReference: 'INSTRUCTION-OBSIDIAN' }, DAY);
    const sent = await submitNoiCertificate(clerk, made.id, { expectedVersion: made.version }, DAY);
    await approveNoiCertificate(approver, made.id, { expectedVersion: sent.version, contentHash: made.contentHash, acceptedWarnings: made.warnings }, DAY);
    const { attempts: [ready] } = await prepareCertificateAttempt(signerCtx, { certificateId: made.id, mandateId: asked.id, commandId: cmd() }, DAY);
    const { attempts: [handed] } = await handOffAttempts(signerCtx, { attempts: [{ attemptId: ready.id, expectedVersion: ready.version }], commandId: cmd() }, DAY);
    await recordReceipt(signerCtx, handed.id, { receivedAt: DAY.toISOString(), acquisition: 'PORTAL', expectedVersion: handed.version, incomingNumber: `SYN-NOI-${serial}`, commandId: cmd() }, DAY);
    const noiKept = await keepProtocol(signerCtx, handed.id, { contentBase64: Buffer.from('протокол за болничния на Okonjo').toString('base64'), mediaType: 'text/plain' });

    return {
        s, slug: tenantId, egn,
        ids: {
            bookId, periodLabel: JULY, employmentId: bruno.id, declarationId: d.id, fileId: file.id, attemptId, noiAttemptId: handed.id, protocolId: kept.id, noiProtocolId: noiKept.id, disputeId: dispute.id,
            recordId: (await prisma.erpDeclarationRecord.findFirstOrThrow({ where: { tenantId, declarationId: d.id, employmentId: bruno.id } })).id,
            documentId: note.id, certificateId: made.id, mandateId: asked.id, runId,
            // НОИ has not answered the certificate, so there is nothing yet for a change to follow.
            changeId: 'change-none', authorityId: s.authorityId,
        },
        planted: [
            ...PEOPLE.flatMap((n) => [n, n.split(' ')[0], n.split(' ')[2], n.split(' ')[2].toUpperCase()]), 'Okonjovski', 'OKONJOVSKI', egn, details.number, account.iban, 'Marzipan', 'Wexford', 'PERIWINKLE', 'TANGERINE', 'MARMALADE', 'OBSIDIAN',
            ...ibans, 'Quarrelsome', 'zanzibar', 'протокол за', 'GENERAL_SICKNESS', 'SICK_NOTE', '1435.56', '143556', '1435,56', '1 435,56',
        ],
        async close() {
            await prisma.erpOfficialFile.deleteMany(mine);
            await prisma.erpDeclarationProtocol.deleteMany(mine);
            await prisma.erpDeclarationAttemptEvent.deleteMany(mine);
            await prisma.erpDeclarationAttempt.deleteMany(mine);
            await prisma.erpNoiCertificate.deleteMany(mine);
            await prisma.erpSickDocument.deleteMany(mine);
            await prisma.erpNoiMandate.deleteMany(mine);
            await s.close();
        },
    };
}
