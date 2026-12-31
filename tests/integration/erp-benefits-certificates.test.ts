/**
 * CERTIFICATES TO НОИ (Inflect Business P24.2), against the real database with
 * synthetic people: from the sick note to НОИ's answer, who may do each step
 * and who may read what, and what happens when the records move.
 */
import { randomUUID } from 'crypto';
import { Role, type PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ACCOUNT, application, at, LIVES, MET, NOW, openBenefitShop, sickNote, type BenefitShop } from '../helpers/erp-benefits-fixtures';
import { IBAN, reasonOf } from '../helpers/erp-payroll-fixtures';
import { cancelAbsence } from '@/app-layer/usecases/erp/hr/absences';
import {
    approveNoiCertificate, discardNoiCertificate, exportNoiCertificateFile, exportNoiControlSheet, listNoiCertificates, prepareNoiCertificate,
    readNoiCertificate, readNoiCertificateContent, submitNoiCertificate,
} from '@/app-layer/usecases/erp/hr/benefits/certificates';
import { saveBenefitDetails } from '@/app-layer/usecases/erp/hr/benefits/details';
import { changeBenefitDocument, readBenefitDocument, withdrawBenefitDocument } from '@/app-layer/usecases/erp/hr/benefits/documents';
import { activateNoiMandate, assertNoiMandateLiveInTx, listBenefitEmployers, listNoiMandates, requestNoiMandate, revokeNoiMandate } from '@/app-layer/usecases/erp/hr/benefits/mandates';
import { certificateForAttemptInTx, settleCertificateInTx } from '@/app-layer/usecases/erp/hr/benefits/settle';
import { payrollBrakes } from '../helpers/erp-declaration-brakes';
import { exportedTo } from '../helpers/erp-owner-export';
import { withSeatsFor } from '../helpers/module-seats';
import { runInTenantContext } from '@/lib/db-context';
import type { Annex10, Annex9 } from '@/lib/erp/benefits/certificates';
import { encryptWithKey } from '@/lib/security/encryption';
import { getTenantDek } from '@/lib/security/tenant-key-manager';

jest.mock('@/lib/erp/declarations/brakes', () => require('../helpers/erp-declaration-brakes').mockedBrakes());

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

let shop: BenefitShop;
beforeAll(async () => {
    shop = await openBenefitShop(prisma, 'noi');
});
afterEach(() => Object.assign(payrollBrakes, { prepare: true }));
afterAll(async () => {
    await shop.close();
    await prisma.$disconnect();
});

const row = (id: string) => prisma.erpNoiCertificate.findUniqueOrThrow({ where: { id } });
const versionOf = async (documentId: string) => (await prisma.erpSickDocument.findUniqueOrThrow({ where: { id: documentId } })).version;
const denials = (reason: string) =>
    prisma.auditLog.count({ where: { tenantId: shop.ws.tenantId, action: 'AUTHZ_DENIED', detailsJson: { path: ['reason'], equals: reason } } });

describe('a sick note, handed over to accepted', () => {
    it('is certified, approved by somebody else, read by its signer and answered', async () => {
        const person = await shop.person('Synthetic Worker Path');
        const note = sickNote();
        const d = await shop.paper(person, { details: note });
        // Issued 31 July, handed over 3 August.
        expect(d).toMatchObject({ dueOn: '2026-09-10', fileBy: '2026-09-10', state: 'TO_PREPARE', overdue: false, needsAbsence: false });

        const made = await shop.prepare(d);
        expect(made).toMatchObject({ annex: 'ANNEX_9', recordCode: 'PRESENT', sequence: 1, status: 'DRAFT', result: 'PENDING', dueOn: '2026-09-10', warnings: [] });
        expect(made.can).toEqual({ submit: true, approve: false, discard: true, readContent: false });
        const sent = await submitNoiCertificate(shop.preparer, made.id, { expectedVersion: 1 }, NOW);
        expect(sent).toMatchObject({ status: 'PENDING_APPROVAL', version: 2 });

        // Neither who prepared it nor who sent it decides; the refusal goes on record.
        expect(await reasonOf(approveNoiCertificate(shop.preparer, made.id, { expectedVersion: 2, contentHash: made.contentHash, acceptedWarnings: [] }, NOW)))
            .toBe('ERP_BENEFIT_SAME_PERSON');
        expect(await denials('ERP_BENEFIT_SAME_PERSON')).toBe(1);
        expect(await reasonOf(approveNoiCertificate(shop.approver, made.id, { expectedVersion: 2, contentHash: '0'.repeat(64), acceptedWarnings: [] }, NOW)))
            .toBe('ERP_BENEFIT_CONTENT_HASH');
        expect(await reasonOf(exportNoiControlSheet(shop.signer, made.id, 'en', NOW))).toBe('ERP_BENEFIT_NOT_APPROVED');
        const approval = { expectedVersion: 2, contentHash: made.contentHash, acceptedWarnings: [] };
        expect(await approveNoiCertificate(shop.approver, made.id, approval, NOW)).toMatchObject({ status: 'APPROVED', version: 3 });
        expect(await approveNoiCertificate(shop.approver, made.id, approval, NOW)).toMatchObject({ status: 'APPROVED', version: 3, replayed: true });

        const whole = await readNoiCertificateContent(shop.signer, made.id, NOW);
        const said = whole.content as Annex9;
        expect(said.person).toMatchObject({ fullName: person.name, identifier: person.egn });
        expect(said.account?.iban).toBe(IBAN);
        expect(said.lines.map((l) => [l.month, l.workingDays])).toEqual([['2026-07', 5], ['2026-08', 5]]);
        const sheet = await exportNoiControlSheet(shop.signer, made.id, 'bg', NOW);
        expect(sheet.csv).toContain(note.number);
        expect(sheet.filename).toBe(`noi-certificate-${made.id.slice(-8)}.csv`);
        expect(await reasonOf(exportNoiCertificateFile(shop.signer, made.id))).toBe('ERP_BENEFIT_LAYOUT_NOT_PINNED');

        const forAttempt = await runInTenantContext(shop.signer, (db) => certificateForAttemptInTx(db, shop.signer, made.id));
        expect(forAttempt).toMatchObject({
            bookId: shop.ws.bookId, annex: 'ANNEX_9', recordCode: 'PRESENT', contentHash: made.contentHash, periodLabel: '2026-08', status: 'APPROVED', decided: false, sourceChanged: false,
        });
        // The database takes a result only from the decision on a filing.
        expect(await reasonOf(runInTenantContext(shop.signer, (db) =>
            settleCertificateInTx(db, shop.signer, made.id, { outcome: 'ACCEPTED', codes: [], incomingNumber: 'SYN-IN-0', decidedAt: NOW })))).toContain('ERP_BENEFIT_NOT_DECIDED');
        expect(await shop.file(made, { outcome: 'ACCEPTED' })).toMatchObject({ result: 'ACCEPTED', refile: null });

        const done = await readNoiCertificate(shop.preparer, made.id, NOW);
        expect(done).toMatchObject({ result: 'ACCEPTED', can: { discard: false } });
        expect(done.acceptedReference).toMatch(/^SYN-IN-/);
        const after = await readBenefitDocument(shop.preparer, d.id, NOW);
        expect(after).toMatchObject({ state: 'ACCEPTED', next: { code: null, why: 'NOTHING_CHANGED' }, can: { prepare: false, restate: true } });
        expect(await reasonOf(shop.prepare(after))).toBe('ERP_BENEFIT_NOTHING_TO_FILE');

        // The account goes to НОИ once: the next note's certificate leaves it out.
        const next = await shop.prepare(await shop.paper(person, { details: sickNote({ leaveFrom: '2026-08-17', leaveTo: '2026-08-21' }) }));
        expect(((await readNoiCertificateContent(shop.signer, next.id, NOW)).content as Annex9).account).toBeNull();
    });

    it('certifies an application for a childcare benefit on annex 10', async () => {
        const person = await shop.person('Synthetic Worker Parent');
        const d = await shop.paper(person, { details: application() });
        expect(d).toMatchObject({ documentKind: 'BENEFIT_APPLICATION', needsAbsence: false });
        const made = await shop.approved(d);
        expect(made).toMatchObject({ annex: 'ANNEX_10', status: 'APPROVED' });
        const said = (await readNoiCertificateContent(shop.signer, made.id, NOW)).content as Annex10;
        expect(said).toMatchObject({ dailyHours: 8, application: { form: 'ANNEX_2', startsOn: '2026-07-20' } });
        expect(await shop.file(made, { outcome: 'ACCEPTED' })).toMatchObject({ result: 'ACCEPTED' });
    });

    it('says by code what is missing, and prepares nothing half filled', async () => {
        const bare = await shop.person('Synthetic Worker Bare', { details: false });
        const d = await shop.paper(bare, { absenceId: null, service: null });
        const view = await readBenefitDocument(shop.preparer, d.id, NOW);
        expect([...view.problems].sort()).toEqual(['ABSENCE_NOT_LINKED', 'BENEFIT_DETAILS_MISSING', 'SERVICE_NOT_STATED']);
        expect(view).toMatchObject({ needsAbsence: true, needsService: true, can: { prepare: false } });
        await expect(shop.prepare(d)).rejects.toMatchObject({ details: { reason: 'ERP_BENEFIT_CERTIFICATE_BLOCKED', problems: view.problems } });
        expect(await prisma.erpNoiCertificate.count({ where: { documentId: d.id } })).toBe(0);
        // The account pay goes to is never put in place of the one declared for benefits.
        await saveBenefitDetails(shop.preparer, bare.id, { ...LIVES, expectedVersion: null, account: null });
        await prisma.erpEmployeeStatutoryRecord.updateMany({ where: { employeeId: bare.employeeId }, data: { bankIban: IBAN, version: { increment: 1 } } });
        expect((await readBenefitDocument(shop.preparer, d.id, NOW)).problems).toContain('ACCOUNT_NOT_DECLARED');
    });

    it('offers preparing when all that is missing is said while preparing', async () => {
        const person = await shop.person('Synthetic Worker Unpaid');
        const details = application();
        const day = new Date(`${details.startsOn}T00:00:00Z`);
        const leave = await prisma.erpAbsence.create({
            data: { tenantId: shop.ws.tenantId, employmentId: person.id, absenceKind: 'UNPAID_LEAVE', startsOn: day, endsOn: day, workingDays: 1, requestedByUserId: shop.preparer.userId },
        });
        await prisma.erpAbsence.update({
            where: { id: leave.id }, data: { absenceStatus: 'APPROVED', decidedByUserId: shop.approver.userId, decidedAt: NOW, version: { increment: 1 } },
        });
        const d = await shop.paper(person, { details });
        expect(await readBenefitDocument(shop.preparer, d.id, NOW)).toMatchObject({ problems: ['INSURED_THAT_DAY_NOT_STATED'], can: { prepare: true } });
        expect(await reasonOf(shop.prepare(d))).toBe('ERP_BENEFIT_CERTIFICATE_BLOCKED');
        expect(await shop.prepare(d, { insuredThatDay: false })).toMatchObject({ status: 'DRAFT' });
    });
});

describe('who may do what', () => {
    it('shows what a certificate says to the person a live mandate names, and to nobody else', async () => {
        const person = await shop.person('Synthetic Worker Private');
        const made = await shop.approved(await shop.paper(person));
        for (const ctx of [shop.preparer, shop.approver]) expect(await reasonOf(readNoiCertificateContent(ctx, made.id, NOW))).toBe('ERP_BENEFIT_NOT_THE_SIGNER');
        expect(await denials('ERP_BENEFIT_NOT_THE_SIGNER')).toBe(2);
        for (const act of [
            readNoiCertificate(shop.hr, made.id, NOW), readNoiCertificateContent(shop.hr, made.id, NOW), listNoiCertificates(shop.hr, {}, NOW), listNoiMandates(shop.hr, shop.ws.bookId, NOW), listBenefitEmployers(shop.hr),
        ]) expect(await reasonOf(act)).toBe('ERP_MEDICAL_VIEW_REQUIRED');
        const reads = () => prisma.auditLog.findMany({ where: { tenantId: shop.ws.tenantId, entityId: made.id, action: 'ERP_NOI_CERTIFICATE_READ' } });
        expect(await reads()).toHaveLength(0);
        await readNoiCertificateContent(shop.signer, made.id, NOW);
        expect(await reads()).toEqual([expect.objectContaining({ userId: shop.signer.userId, detailsJson: expect.objectContaining({ category: 'access' }) })]);
        // An API key is no person, whoever made it.
        expect(await reasonOf(readNoiCertificateContent({ ...shop.signer, apiKeyId: 'key-1' }, made.id, NOW))).toBe('ERP_PERSON_REQUIRED');
    });

    it('lets nobody prepare, approve or read a certificate about themselves', async () => {
        const mine = await shop.person('Synthetic Worker Preparer', { accountUserId: shop.signer.userId as string });
        const d = await shop.paper(mine);
        const own = { ...shop.signer };
        expect(await reasonOf(prepareNoiCertificate(own, d.id, { expectedVersion: 1, commandId: randomUUID() }, NOW))).toBe('ERP_HR_OWN_RECORD');
        const made = await shop.prepare(d);
        expect(await reasonOf(submitNoiCertificate(own, made.id, { expectedVersion: 1 }, NOW))).toBe('ERP_HR_OWN_RECORD');
        await submitNoiCertificate(shop.preparer, made.id, { expectedVersion: 1 }, NOW);
        expect(await reasonOf(approveNoiCertificate(own, made.id, { expectedVersion: 2, contentHash: made.contentHash, acceptedWarnings: [] }, NOW))).toBe('ERP_HR_OWN_RECORD');
        expect(await reasonOf(readNoiCertificateContent(own, made.id, NOW))).toBe('ERP_HR_OWN_RECORD');
        expect(await reasonOf(discardNoiCertificate(own, made.id, { expectedVersion: 2, code: 'PREPARED_IN_ERROR' }, NOW))).toBe('ERP_HR_OWN_RECORD');
        // The refusals say that somebody asked, and never about which paper.
        const rows = await prisma.auditLog.findMany({ where: { tenantId: shop.ws.tenantId, action: 'AUTHZ_DENIED', detailsJson: { path: ['reason'], equals: 'ERP_HR_OWN_RECORD' } } });
        expect(rows.length).toBe(5);
        expect(JSON.stringify(rows)).not.toContain(d.id);
        expect(JSON.stringify(rows)).not.toContain(made.id);
    });

    it('puts a mandate in force through a second person, and ends it at once', async () => {
        const ask = {
            bookId: shop.ws.bookId, signerUserId: shop.approver.userId as string, evidenceReference: 'SYN-ANNEX-13/2', evidenceSha256: 'A'.repeat(64),
            validFrom: '2026-08-01', validTo: '2026-08-31', commandId: randomUUID(),
        };
        const m = await requestNoiMandate(shop.preparer, ask, NOW);
        expect(m).toMatchObject({ state: 'REQUESTED', evidenceSha256: 'a'.repeat(64), can: { activate: false } });
        expect(await requestNoiMandate(shop.preparer, ask, NOW)).toMatchObject({ id: m.id, replayed: true });
        expect(await reasonOf(requestNoiMandate(shop.preparer, { ...ask, validTo: null }, NOW))).toBe('ERP_HR_COMMAND_REUSED');
        expect(await reasonOf(requestNoiMandate(shop.preparer, { ...ask, signerUserId: 'nobody', commandId: randomUUID() }, NOW))).toBe('ERP_FIELD_INVALID');
        // Whoever signs needs a seat, where ERP is bought by the seat (#6939).
        expect(await withSeatsFor(prisma, shop.preparer.tenantId, 'ERP', [shop.preparer.userId as string], () =>
            reasonOf(requestNoiMandate(shop.preparer, { ...ask, commandId: randomUUID() }, NOW)))).toBe('ERP_PERSON_WITHOUT_SEAT');
        // Whoever only approves has an employer to choose as well.
        expect(await listBenefitEmployers(shop.approver)).toEqual([{ id: shop.ws.bookId, code: expect.any(String), name: expect.any(String) }]);
        // Neither who asked nor whom it names.
        for (const ctx of [shop.preparer, shop.approver]) expect(await reasonOf(activateNoiMandate(ctx, m.id, { expectedVersion: 1 }, NOW))).toBe('ERP_BENEFIT_SAME_PERSON');
        const live = (id: string, need: { bookId?: string; signerUserId?: string } = {}, now = NOW) =>
            runInTenantContext(shop.signer, (db) => assertNoiMandateLiveInTx(db, shop.signer, id, { bookId: shop.ws.bookId, ...need }, now));
        expect(await reasonOf(live(m.id))).toBe('ERP_BENEFIT_MANDATE_REQUESTED');
        expect(await activateNoiMandate(shop.signer, m.id, { expectedVersion: 1 }, NOW)).toMatchObject({ state: 'LIVE', version: 2 });
        expect(await live(m.id, { signerUserId: shop.approver.userId as string })).toMatchObject({ id: m.id });
        expect(await reasonOf(live(m.id, { signerUserId: shop.signer.userId as string }))).toBe('ERP_BENEFIT_MANDATE_NOT_YOURS');
        expect(await reasonOf(live(m.id, { bookId: 'another' }))).toBe('ERP_BENEFIT_MANDATE_BOOK');
        expect(await reasonOf(live(m.id, {}, at('2026-09-01')))).toBe('ERP_BENEFIT_MANDATE_EXPIRED');
        expect(await reasonOf(live(m.id, {}, at('2026-07-31')))).toBe('ERP_BENEFIT_MANDATE_NOT_YET_VALID');
        expect(await revokeNoiMandate(shop.preparer, m.id, { expectedVersion: 2, code: 'REPLACED' }, NOW)).toMatchObject({ state: 'REVOKED' });
        expect(await reasonOf(live(m.id))).toBe('ERP_BENEFIT_MANDATE_REVOKED');
        const listed = (await listNoiMandates(shop.preparer, shop.ws.bookId, NOW)).rows.find((r) => r.id === m.id);
        expect(listed).toMatchObject({ revocationCode: 'REPLACED', can: { activate: false, revoke: false } });
        // Written once, whoever writes.
        await expect(prisma.erpNoiMandate.update({ where: { id: m.id }, data: { revokedAt: null, revokedByUserId: null, revocationCode: null, version: 4 } })).rejects.toThrow('ERP_BENEFIT_');
    });
});

describe('when the records move', () => {
    it('refuses an approval once the absence behind it changed, and prepares anew from what stands', async () => {
        const person = await shop.person('Synthetic Worker Moved');
        const d = await shop.paper(person);
        const made = await shop.prepare(d);
        await submitNoiCertificate(shop.preparer, made.id, { expectedVersion: 1 }, NOW);
        const absenceId = (await prisma.erpSickDocument.findUniqueOrThrow({ where: { id: d.id } })).absenceId as string;
        await cancelAbsence(shop.preparer, absenceId, { expectedVersion: 1 }, NOW);
        const approval = { expectedVersion: 2, contentHash: made.contentHash, acceptedWarnings: [] };
        expect(await reasonOf(approveNoiCertificate(shop.approver, made.id, approval, NOW))).toBe('ERP_BENEFIT_SOURCE_CHANGED');
        expect(await row(made.id)).toMatchObject({ certificateStatus: 'PENDING_APPROVAL', version: 2 });
        expect(await reasonOf(shop.prepare(d))).toBe('ERP_BENEFIT_CERTIFICATE_OPEN');
        await discardNoiCertificate(shop.approver, made.id, { expectedVersion: 2, code: 'SOURCE_CHANGED' }, NOW);
        expect((await readBenefitDocument(shop.preparer, d.id, NOW)).problems).toEqual(['ABSENCE_NOT_APPROVED']);
        // The leave as it was granted in the end: longer than the note.
        const absence = await shop.sick(person, '2026-07-27', '2026-08-10');
        const linked = await changeBenefitDocument(shop.preparer, d.id, { expectedVersion: d.version, absenceId: absence }, NOW);
        expect(await shop.prepare(linked)).toMatchObject({ sequence: 2, recordCode: 'PRESENT', warnings: ['ABSENCE_DATES_DIFFER'] });
    });

    it('believes what a note says of itself, warns when the dates say otherwise, and counts no day twice', async () => {
        const person = await shop.person('Synthetic Worker Continued');
        const absenceId = await shop.sick(person, '2026-07-06', '2026-08-07');
        const first = sickNote({ issuedOn: '2026-07-06', leaveFrom: '2026-07-06', leaveTo: '2026-07-31' });
        await shop.paper(person, { details: first, absenceId });
        const overlapping = await shop.paper(person, {
            details: sickNote({ leaveFrom: '2026-07-30', leaveTo: '2026-08-07', continuation: 'CONTINUATION', continuesNumber: first.number }), absenceId,
        });
        const made = await shop.prepare(overlapping);
        expect(made.warnings).toEqual(['ABSENCE_DATES_DIFFER', 'OVERLAPS_EARLIER_NOTE']);
        const said = (await readNoiCertificateContent(shop.signer, made.id, NOW)).content as Annex9;
        expect(said.note.continuation).toBe('CONTINUATION');
        expect(said.lines.map((l) => l.workingDays)).toEqual([0, 5]);
        await submitNoiCertificate(shop.preparer, made.id, { expectedVersion: 1 }, NOW);
        await expect(approveNoiCertificate(shop.approver, made.id, { expectedVersion: 2, contentHash: made.contentHash, acceptedWarnings: ['ABSENCE_DATES_DIFFER'] }, NOW))
            .rejects.toMatchObject({ details: { reason: 'ERP_BENEFIT_WARNINGS_NOT_ACCEPTED', warnings: ['OVERLAPS_EARLIER_NOTE'] } });
        const later = await shop.paper(person, { details: sickNote({ leaveFrom: '2026-08-08', leaveTo: '2026-08-12' }), absenceId: await shop.sick(person, '2026-08-08', '2026-08-12') });
        expect((await readBenefitDocument(shop.preparer, later.id, NOW)).warnings).toEqual(['FIRST_FOLLOWS_PREVIOUS']);
    });

    it('files a returned certificate again within three working days', async () => {
        const person = await shop.person('Synthetic Worker Returned');
        const d = await shop.paper(person);
        const made = await shop.approved(d, {}, at('2026-09-09'));
        const answer = await shop.file(made, { outcome: 'REJECTED', codes: ['E-104'] }, at('2026-09-10'));
        expect(answer).toEqual({ certificateId: made.id, documentId: d.id, result: 'RETURNED', refile: { documentId: d.id, recordCode: 'PRESENT', dueOn: '2026-09-15' } });
        const view = await readBenefitDocument(shop.preparer, d.id, at('2026-09-11'));
        expect(view).toMatchObject({ state: 'RETURNED', overdue: false, next: { code: 'PRESENT', why: 'RETURNED' }, certificate: { refileDueOn: '2026-09-15' } });
        const again = await shop.approved(view, {}, at('2026-09-11'));
        expect(again).toMatchObject({ sequence: 2, recordCode: 'PRESENT', dueOn: '2026-09-15', warnings: [] });
        expect(await shop.file(again, { outcome: 'ACCEPTED' }, at('2026-09-14'))).toMatchObject({ result: 'ACCEPTED' });
        expect((await readNoiCertificate(shop.preparer, made.id, NOW)).resultCodes).toEqual(['E-104']);
    });

    it('corrects what НОИ holds with a whole new form, and deletes it when a field it is known by was wrong', async () => {
        const person = await shop.person('Synthetic Worker Corrected');
        const details = sickNote();
        const d = await shop.paper(person, { details });
        const first = await shop.approved(d);
        await shop.file(first, { outcome: 'ACCEPTED' });
        const changed = await changeBenefitDocument(shop.preparer, d.id, { expectedVersion: 1, details: { ...details, reason: 'QUARANTINE' } }, NOW);
        const correction = await shop.approved(changed);
        expect(correction).toMatchObject({ recordCode: 'CORRECT', sequence: 2, dueOn: '2027-06-30' });
        await shop.file(correction, { outcome: 'ACCEPTED' });

        const renumbered = await changeBenefitDocument(shop.preparer, d.id, { expectedVersion: 2, details: sickNote({ reason: 'QUARANTINE' }) }, NOW);
        const deletion = await shop.approved(renumbered);
        expect(deletion).toMatchObject({ recordCode: 'DELETE', sequence: 3 });
        // It repeats what НОИ holds, under the number НОИ knows.
        expect(((await readNoiCertificateContent(shop.signer, deletion.id, NOW)).content as Annex9).note.number).toBe(details.number);
        expect(await shop.file(deletion, { outcome: 'ACCEPTED' })).toMatchObject({ refile: { recordCode: 'PRESENT', dueOn: '2026-09-10' } });
        const anew = await shop.approved(renumbered);
        expect(anew).toMatchObject({ recordCode: 'PRESENT', sequence: 4 });
        await shop.file(anew, { outcome: 'ACCEPTED' });

        // Annulled by who issued it: the one НОИ holds is deleted, and nothing follows.
        await withdrawBenefitDocument(shop.preparer, d.id, { expectedVersion: 3, code: 'ISSUER_ANNULLED' }, NOW);
        const view = await readBenefitDocument(shop.preparer, d.id, NOW);
        expect(view).toMatchObject({ documentStatus: 'ANNULLED', state: 'TO_DELETE', next: { code: 'DELETE', why: 'WITHDRAWN' } });
        // After 30 June of the next year only НОИ's own instruction opens it.
        expect(await reasonOf(shop.prepare(view, {}, at('2027-07-01')))).toBe('ERP_BENEFIT_CORRECTION_TOO_LATE');
        const last = await shop.approved(view, { instructionReference: 'SYN-NOI-LETTER' }, at('2027-07-01'));
        expect(last).toMatchObject({ recordCode: 'DELETE', warnings: ['CORRECTION_ON_INSTRUCTION'] });
        expect(await shop.file(last, { outcome: 'ACCEPTED' }, at('2027-07-01'))).toMatchObject({ refile: null });
        expect(await readBenefitDocument(shop.preparer, d.id, NOW)).toMatchObject({ state: 'CLOSED', can: { prepare: false } });
    });
});

describe('twice, at once and by hand', () => {
    it('gives one certificate for one command, and one for two people at once', async () => {
        const person = await shop.person('Synthetic Worker Twice');
        const d = await shop.paper(person);
        const input = { expectedVersion: d.version, commandId: randomUUID() };
        const [a, b] = await Promise.all([prepareNoiCertificate(shop.preparer, d.id, input, NOW), prepareNoiCertificate(shop.preparer, d.id, input, NOW)]);
        expect(a.id).toBe(b.id);
        expect([a.replayed ?? false, b.replayed ?? false].sort()).toEqual([false, true]);
        expect(await reasonOf(prepareNoiCertificate(shop.preparer, d.id, { ...input, countIn: 'HOURS' }, NOW))).toBe('ERP_HR_COMMAND_REUSED');
        await discardNoiCertificate(shop.preparer, a.id, { expectedVersion: 1, code: 'PREPARED_IN_ERROR' }, NOW);
        const raced = await Promise.all([shop.preparer, shop.approver].map((ctx) => reasonOf(prepareNoiCertificate(ctx, d.id, { expectedVersion: d.version, commandId: randomUUID() }, NOW))));
        expect(raced.sort()).toEqual(['ERP_BENEFIT_CERTIFICATE_OPEN', 'accepted']);
        expect(await prisma.erpNoiCertificate.count({ where: { documentId: d.id } })).toBe(2);
    });

    it('takes one of two decisions on one certificate', async () => {
        const person = await shop.person('Synthetic Worker Decided');
        const made = await shop.prepare(await shop.paper(person));
        await submitNoiCertificate(shop.preparer, made.id, { expectedVersion: 1 }, NOW);
        const approval = { expectedVersion: 2, contentHash: made.contentHash, acceptedWarnings: [] };
        const both = await Promise.all([
            reasonOf(approveNoiCertificate(shop.approver, made.id, approval, NOW)),
            reasonOf(discardNoiCertificate(shop.signer, made.id, { expectedVersion: 2, code: 'NOT_SUBMITTED' }, NOW)),
        ]);
        expect(both.filter((r) => r === 'accepted')).toHaveLength(1);
        expect(both.filter((r) => r === 'ERP_STALE_VERSION')).toHaveLength(1);
    });

    it('pauses preparing and nothing else', async () => {
        const d = await shop.paper(await shop.person('Synthetic Worker Paused'));
        payrollBrakes.prepare = false;
        expect(await reasonOf(shop.prepare(d))).toBe('ERP_DECLARATION_PREPARE_PAUSED');
        expect((await readBenefitDocument(shop.preparer, d.id, NOW)).id).toBe(d.id);
    });

    it('keeps every word encrypted, out of the audit trail and out of the hashes anybody could test', async () => {
        const person = await shop.person('Synthetic Worker Sealed');
        const note = sickNote();
        const made = await shop.approved(await shop.paper(person, { details: note }));
        const raw = JSON.stringify(await prisma.$queryRawUnsafe(
            'SELECT to_jsonb(c) AS c, to_jsonb(d) AS d, to_jsonb(p) AS p FROM "ErpNoiCertificate" c JOIN "ErpSickDocument" d ON d."id" = c."documentId" '
            + 'JOIN "ErpInsuredPersonDetail" p ON p."employmentId" = c."employmentId" WHERE c."id" = $1', made.id));
        const trail = JSON.stringify(await prisma.auditLog.findMany({ where: { tenantId: shop.ws.tenantId } }));
        for (const secret of [note.number, person.egn, person.name, IBAN, 'GENERAL_SICKNESS', LIVES.address, 'SYN-SERVICE-BOOK', ACCOUNT.bic]) {
            expect(raw).not.toContain(secret);
            expect(trail).not.toContain(secret);
        }
        expect(await row(made.id)).toMatchObject({ contentHash: made.contentHash });
    });

    it('is held by the database for every writer', async () => {
        const person = await shop.person('Synthetic Worker Guarded');
        const d = await shop.paper(person);
        const made = await shop.approved(d);
        const change = (data: Parameters<typeof prisma.erpNoiCertificate.update>[0]['data']) => prisma.erpNoiCertificate.update({ where: { id: made.id }, data });
        await expect(change({ dueOn: at('2027-01-01'), version: 4 })).rejects.toThrow('ERP_BENEFIT_FIXED');
        await expect(change({ certificatePayload: '{"content":{}}', version: 4 })).rejects.toThrow('ERP_BENEFIT_FIXED');
        await expect(change({ certificateResult: 'ACCEPTED', acceptedReference: 'SYN', resultAt: NOW, version: 4 })).rejects.toThrow('ERP_BENEFIT_NOT_DECIDED');
        await expect(change({ certificateStatus: 'DRAFT', version: 4 })).rejects.toThrow(/ERP_BENEFIT_|constraint/);
        // Withdrawn while an approved certificate waits: it is not filed any more.
        await withdrawBenefitDocument(shop.preparer, d.id, { expectedVersion: await versionOf(d.id), code: 'RECORDED_IN_ERROR' }, NOW);
        await expect(shop.file(made, { outcome: 'ACCEPTED' })).rejects.toMatchObject({ details: { reason: 'ERP_BENEFIT_SOURCE_CHANGED' } });
        await expect(prisma.erpDeclarationAttempt.create({
            data: {
                tenantId: shop.ws.tenantId, bookId: shop.ws.bookId, attemptService: 'NOI_ANNEX_9', certificateId: made.id, attemptNo: 1, attemptStatus: 'READY', contentHash: made.contentHash, adapterCode: 'SYN',
                attemptChannel: 'PORTAL_HANDOFF', ownerUserId: 'x', authorityId: shop.mandateId, commandId: randomUUID(), commandHash: '2'.repeat(64), createdByUserId: 'x',
            },
        })).rejects.toThrow('ERP_BENEFIT_DOCUMENT_NOT_VALID');
        expect(await runInTenantContext(shop.signer, (db) => certificateForAttemptInTx(db, shop.signer, made.id))).toMatchObject({ sourceChanged: true });
        // A key rotation re-wraps the text and changes nothing else.
        const stored = async () => (await prisma.$queryRawUnsafe<Array<{ v: string }>>('SELECT "certificatePayload" AS v FROM "ErpNoiCertificate" WHERE "id" = $1', made.id))[0].v;
        const before = await stored();
        const rewrapped = encryptWithKey(await getTenantDek(shop.ws.tenantId), 'synthetic');
        await prisma.$executeRawUnsafe('UPDATE "ErpNoiCertificate" SET "certificatePayload" = $1 WHERE "id" = $2', rewrapped, made.id);
        expect(await stored()).toBe(rewrapped);
        expect(before).not.toBe(rewrapped);
        expect(await reasonOf(exportNoiControlSheet(shop.signer, made.id, 'en', NOW))).not.toBe('accepted');
    });
});

it('states nothing of its own about earlier service', async () => {
    const person = await shop.person('Synthetic Worker Service');
    const d = await shop.paper(person, { service: { ...MET, sixMonths: 'NOT_MET', sixMonthsReachedOn: '2026-08-04' } });
    const made = await shop.prepare(d);
    const said = (await readNoiCertificateContent(shop.signer, made.id, NOW)).content as Annex9;
    // The employer's two days, and those after the service was reached.
    expect(said.lines.map((l) => l.workingDays)).toEqual([2, 3]);
    expect(said.sixMonths).toEqual({ state: 'NOT_MET', reachedOn: '2026-08-04' });
});

it('gives an Owner’s export each filing to НОИ only with every key its page asks for (#6956)', async () => {
    const person = await shop.person('Synthetic Worker Export');
    await shop.file(await shop.approved(await shop.paper(person)), { outcome: 'ACCEPTED' });
    const export_ = async (label: string, keys: Parameters<typeof shop.ws.addMember>[2]) => exportedTo(await shop.ws.ctxOf(await shop.ws.addMember(label, Role.OWNER, keys)));
    const payrollAlone = await export_('exports-pay', ['erp.payroll_view']);
    const withoutBank = await export_('exports-health', ['erp.payroll_view', 'erp.medical_view']);
    const all = await export_('exports-all', ['erp.payroll_view', 'erp.medical_view', 'erp.bank_view', 'erp.treasury_view']);

    // The account a benefit is paid to stands in the employee's details and in the certificate.
    expect(all.refused).toEqual([]);
    expect(JSON.stringify(all.rows.filter((r) => r.kind === 'sick-pay' && r.record === 'insured-person'))).toContain(IBAN);
    expect(JSON.stringify(all.rows.filter((r) => r.record === 'sick-pay-certificate'))).toContain(IBAN);
    expect(all.rows.filter((r) => r.kind === 'sick-pay' && r.record === 'declaration-attempt').length).toBeGreaterThan(0);
    for (const { rows, refused } of [payrollAlone, withoutBank]) {
        expect(refused).toContain('sick-pay');
        expect(JSON.stringify(rows)).not.toContain(IBAN);
        expect(rows.filter((r) => (r.certificateId ?? null) !== null)).toEqual([]);
    }
    expect(payrollAlone.refused).toEqual(expect.arrayContaining(['absence', 'payslips']));
    expect(withoutBank.rows.some((r) => r.record === 'sick-document')).toBe(true);

    // Between them the two kinds hold every attempt and every set of details, each once.
    const ids = (record: string) => all.rows.filter((r) => r.record === record).map((r) => r.id).sort();
    const mine = { where: { tenantId: shop.ws.tenantId }, select: { id: true } };
    expect(ids('declaration-attempt')).toEqual((await prisma.erpDeclarationAttempt.findMany(mine)).map((r) => r.id).sort());
    expect(ids('insured-person')).toEqual((await prisma.erpInsuredPersonDetail.findMany(mine)).map((r) => r.id).sort());
    expect(ids('declaration-protocol')).toEqual((await prisma.erpDeclarationProtocol.findMany(mine)).map((r) => r.id).sort());
});
