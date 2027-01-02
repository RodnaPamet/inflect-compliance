/**
 * P32.1 against the real database, with synthetic people: НОИ's own file of an
 * approved certificate, what changes after НОИ accepted one, and the log of the
 * papers the employer was handed.
 */
import { randomUUID } from 'crypto';
import { Role, type PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { at, NOW, openBenefitShop, sickNote, type BenefitShop, type Insured } from '../helpers/erp-benefits-fixtures';
import { reasonOf } from '../helpers/erp-payroll-fixtures';
import { cancelAbsence } from '@/app-layer/usecases/erp/hr/absences';
import { approveNoiCertificate, discardNoiCertificate, prepareNoiCertificate, prepareNoiChangeCertificate, readNoiCertificateContent, submitNoiCertificate } from '@/app-layer/usecases/erp/hr/benefits/certificates';
import { readNoiCertificateFile, writeNoiCertificateFile } from '@/app-layer/usecases/erp/hr/benefits/certificate-file';
import { exportBenefitPaperLog, readBenefitPaperLog, recordBenefitChange, withdrawBenefitChange } from '@/app-layer/usecases/erp/hr/benefits/changes';
import { changeBenefitDocument, readBenefitDocument } from '@/app-layer/usecases/erp/hr/benefits/documents';
import { contentDigest, readStoredCertificateInTx, type StoredCertificate } from '@/app-layer/usecases/erp/hr/benefits/sources';
import { assertReadsCertificate } from '@/app-layer/usecases/erp/hr/benefits/signer';
import { saveDeclarationEmployer } from '@/app-layer/usecases/erp/hr/declarations/details';
import { getEmployment, terminateEmployment } from '@/app-layer/usecases/erp/hr/employments';
import { downloadOfficialFile } from '@/app-layer/usecases/erp/hr/official-files';
import { runInTenantContext } from '@/lib/db-context';
import type { BenefitChangeDetails } from '@/lib/erp/benefits/changes';
import { EMPTY_EMPLOYER_FILING, type EmployerFilingDetails } from '@/lib/erp/official/employer';
import { checkOfficialXml } from '@/lib/erp/official/open.server';

jest.mock('@/lib/erp/declarations/brakes', () => require('../helpers/erp-declaration-brakes').mockedBrakes());

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const FILING: EmployerFilingDetails = {
    ...EMPTY_EMPLOYER_FILING, region: 'София', municipality: 'Столична', city: 'София', postCode: '1000', street: 'ул. Синтетична 1', noiOffice: 21,
    representative: { firstName: 'Синтетична', middleName: 'Тестова', familyName: 'Управителка', position: 'управител' },
};
const NO_CHANGE: BenefitChangeDetails = { kinds: [], since: null, diedOn: null, paidLeave: null, otherText: null, logNumber: null };
const OTHER: BenefitChangeDetails = { ...NO_CHANGE, kinds: ['OTHER'], since: '2026-08-05', otherText: 'Синтетично обстоятелство', logNumber: 'ВХ-41' };

let shop: BenefitShop;
beforeAll(async () => {
    shop = await openBenefitShop(prisma, 'noi-changes');
    await prisma.erpBook.update({ where: { id: shop.ws.bookId }, data: { entityLabel: 'Синтетичен работодател ООД' } });
});
afterAll(async () => {
    await shop.close();
    await prisma.$disconnect();
});

/** What the files state about the employer is the payroll clerk's to record. */
async function recordEmployer(): Promise<void> {
    if (await prisma.erpDeclarationEmployerDetail.count({ where: { bookId: shop.ws.bookId } })) return;
    const clerk = await shop.ws.ctxOf(await shop.ws.addMember('clerk', Role.OWNER, ['erp.payroll_view']));
    await saveDeclarationEmployer(clerk, shop.ws.bookId, { activityRow: '49', expectedVersion: null, filing: FILING });
}
/** What the signer takes away. */
const textOf = async (fileId: string) => (await downloadOfficialFile(shop.signer, fileId)).bytes.toString('utf8');

/** A certificate НОИ accepted on 3 August. */
async function accepted(name: string): Promise<{ person: Insured; documentId: string; certificateId: string }> {
    const person = await shop.person(name);
    const d = await shop.paper(person, { details: sickNote() });
    const made = await shop.approved(d);
    await shop.file(made, { outcome: 'ACCEPTED' });
    return { person, documentId: d.id, certificateId: made.id };
}
const record = (documentId: string, receivedOn: string, details: BenefitChangeDetails, now = at('2026-08-07'), commandId: string = randomUUID()) =>
    recordBenefitChange(shop.preparer, documentId, { receivedOn, details, commandId }, now);

describe('the file of an approved certificate', () => {
    it('is written by the signer alone, once the employer details are there, and stays what it was', async () => {
        const made = await shop.approved(await shop.paper(await shop.person('Ана Синтетична Петрова')));
        // Nobody else reads what it says, whoever prepared or approved it.
        for (const ctx of [shop.preparer, shop.approver]) {
            expect(await reasonOf(assertReadsCertificate(ctx, made.id, NOW))).toBe('ERP_BENEFIT_NOT_THE_SIGNER');
            expect(await reasonOf(writeNoiCertificateFile(ctx, made.id, NOW))).toBe('ERP_BENEFIT_NOT_THE_SIGNER');
        }
        await expect(assertReadsCertificate(shop.signer, made.id, NOW)).resolves.toBeUndefined();
        expect(await readNoiCertificateFile(shop.signer, made.id, NOW)).toEqual({
            files: [], missing: ['region', 'city', 'noiOffice', 'familyName', 'position'], problems: [], preparedBefore: false,
        });
        expect(await reasonOf(writeNoiCertificateFile(shop.signer, made.id, NOW))).toBe('ERP_OFFICIAL_DETAILS_MISSING');
        await recordEmployer();

        // Numbered among the files of the day they are really written on.
        const today = new Date();
        const numbered = (name: string) => Number(/^Pril9_\d{8}_(\d+)\.xml$/.exec(name)?.[1]);
        const file = await writeNoiCertificateFile(shop.signer, made.id, today);
        expect(await reasonOf(downloadOfficialFile(shop.approver, file.id))).toBe('ERP_BENEFIT_NOT_THE_SIGNER');
        expect(file).toMatchObject({ layout: 'NOI_ANNEX_9', name: expect.stringMatching(/^Pril9_/) });
        // The same certificate gives the same file: what was produced is kept, never made anew.
        expect(await writeNoiCertificateFile(shop.signer, made.id, at('2026-08-04'))).toMatchObject({ id: file.id, sha256: file.sha256 });
        expect(checkOfficialXml('NOI_ANNEX_9', await textOf(file.id))).toEqual([]);
        // A second one that day takes the next number.
        const other = await shop.approved(await shop.paper(await shop.person('Боян Синтетичен Иванов')));
        expect(numbered((await writeNoiCertificateFile(shop.signer, other.id, today)).name)).toBe(numbered(file.name) + 1);

        await shop.file(made, { outcome: 'ACCEPTED' });
        expect(await reasonOf(writeNoiCertificateFile(shop.signer, made.id, NOW))).toBe('ERP_BENEFIT_ANSWERED');
        expect((await readNoiCertificateFile(shop.signer, made.id, NOW)).files.map((f) => f.id)).toEqual([file.id]);
    });

    it('is refused for a draft, and names the field that does not fit without repeating it', async () => {
        await recordEmployer();
        const person = await shop.person('Latin Synthetic Name');
        const draft = await shop.prepare(await shop.paper(person));
        expect(await reasonOf(writeNoiCertificateFile(shop.signer, draft.id, NOW))).toBe('ERP_BENEFIT_NOT_APPROVED');
        const made = await shop.approved(await shop.paper(person, { details: sickNote({ leaveFrom: '2026-07-13', leaveTo: '2026-07-17', issuedOn: '2026-07-13' }) }));
        const refusal = await writeNoiCertificateFile(shop.signer, made.id, NOW).catch((e: unknown) => e);
        expect(refusal).toMatchObject({ details: { problems: [{ field: 'personNames', code: 'LETTERS_NOT_ALLOWED' }] } });
        expect(JSON.stringify(refusal)).not.toContain('Latin');
        expect(await prisma.erpOfficialFile.count({ where: { tenantId: shop.ws.tenantId, subjectId: { in: [draft.id, made.id] } } })).toBe(0);
    });
});

describe('a change after НОИ accepted the certificate', () => {
    it('is due three working days on, goes the same way, and is filed in section II', async () => {
        const { documentId } = await accepted('Вяра Синтетична Колева');
        // Friday 7 August: Wednesday 12 August is the third working day after it.
        const change = await record(documentId, '2026-08-07', OTHER);
        expect(change).toMatchObject({ dueOn: '2026-08-12', state: 'TO_PREPARE', overdue: false, certificate: null, can: { prepare: true, withdraw: true }, replayed: false });
        expect(await readBenefitDocument(shop.preparer, documentId, at('2026-08-07'))).toMatchObject({ changeDueOn: '2026-08-12' });

        await recordEmployer();
        const day = at('2026-08-10');
        const command = { expectedVersion: change.version, commandId: randomUUID() };
        const made = await prepareNoiChangeCertificate(shop.preparer, documentId, change.id, command, day);
        expect(made).toMatchObject({ changeId: change.id, dueOn: '2026-08-12', warnings: [], recordCode: 'PRESENT' });
        expect((await prepareNoiChangeCertificate(shop.preparer, documentId, change.id, command, day)).id).toBe(made.id);
        // One certificate at a time, and nothing is withdrawn from under it.
        expect(await reasonOf(prepareNoiChangeCertificate(shop.preparer, documentId, change.id, { ...command, commandId: randomUUID() }, day))).toBe('ERP_BENEFIT_NOTHING_TO_FILE');
        expect(await reasonOf(withdrawBenefitChange(shop.preparer, documentId, change.id, { expectedVersion: change.version }, day))).toBe('ERP_BENEFIT_STEP');

        const sent = await submitNoiCertificate(shop.preparer, made.id, { expectedVersion: made.version }, day);
        const decision = { expectedVersion: sent.version, contentHash: made.contentHash, acceptedWarnings: [] };
        expect(await reasonOf(approveNoiCertificate(shop.preparer, made.id, decision, day))).toBe('ERP_BENEFIT_SAME_PERSON');
        await approveNoiCertificate(shop.approver, made.id, decision, day);
        const file = await writeNoiCertificateFile(shop.signer, made.id, day);
        const xml = await textOf(file.id);
        expect(xml).toContain('<FlagCertificate>2</FlagCertificate>');
        expect(xml).toContain('Синтетично обстоятелство');
        await shop.file(made, { outcome: 'ACCEPTED' }, day);
        const after = await readBenefitDocument(shop.preparer, documentId, day);
        expect(after).toMatchObject({ state: 'ACCEPTED', changeDueOn: null, changes: [{ id: change.id, state: 'ACCEPTED', can: { prepare: false, withdraw: false } }] });
    });

    it('is refused before НОИ holds a certificate, on a day to come, or when the records say otherwise', async () => {
        const waiting = await shop.paper(await shop.person('Гана Синтетична Минева'));
        expect(await reasonOf(record(waiting.id, '2026-08-07', OTHER))).toBe('ERP_BENEFIT_CHANGE_NEEDS_CERTIFICATE');
        const { person, documentId } = await accepted('Деян Синтетичен Русев');
        expect(await reasonOf(record(documentId, '2026-08-08', OTHER))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(record(documentId, '2026-08-07', { ...OTHER, since: '2026-08-20' }))).toBe('ERP_BENEFIT_CHANGE_INVALID');
        const ended: BenefitChangeDetails = { ...NO_CHANGE, kinds: ['EMPLOYMENT_ENDED'], since: '2026-08-06' };
        expect(await reasonOf(record(documentId, '2026-08-07', ended))).toBe('ERP_BENEFIT_CHANGE_NOT_ENDED');
        // The leave stops with the contract, and the note goes on naming it.
        const was = await prisma.erpAbsence.findFirstOrThrow({ where: { employmentId: person.id }, orderBy: { id: 'asc' } });
        await cancelAbsence(shop.preparer, was.id, { expectedVersion: was.version });
        const d = await readBenefitDocument(shop.preparer, documentId, at('2026-08-07'));
        await changeBenefitDocument(shop.preparer, documentId, { expectedVersion: d.version, absenceId: await shop.sick(person, '2026-07-27', '2026-08-05') }, at('2026-08-07'));
        const { version } = await getEmployment(shop.preparer, person.id);
        await terminateEmployment(shop.preparer, person.id, { occurredOn: '2026-08-05', effectiveOn: '2026-08-05', terminationGround: 'MUTUAL_AGREEMENT', expectedVersion: version });
        expect(await record(documentId, '2026-08-07', ended)).toMatchObject({ state: 'TO_PREPARE', details: { since: '2026-08-06' } });
        // It happens once.
        expect(await reasonOf(record(documentId, '2026-08-07', ended))).toBe('ERP_BENEFIT_CHANGE_RECORDED');
    });

    it('is one for one command, and withdrawn when it was recorded in error', async () => {
        const { documentId } = await accepted('Ема Синтетична Добрева');
        const commandId = randomUUID();
        const first = await record(documentId, '2026-08-07', OTHER, at('2026-08-07'), commandId);
        expect(await record(documentId, '2026-08-07', OTHER, at('2026-08-07'), commandId)).toMatchObject({ id: first.id, replayed: true });
        expect(await reasonOf(record(documentId, '2026-08-06', OTHER, at('2026-08-07'), commandId))).toBe('ERP_HR_COMMAND_REUSED');
        const gone = await withdrawBenefitChange(shop.preparer, documentId, first.id, { expectedVersion: first.version }, at('2026-08-07'));
        expect(gone).toMatchObject({ state: 'WITHDRAWN', overdue: false, can: { prepare: false, withdraw: false } });
        expect(await reasonOf(prepareNoiChangeCertificate(shop.preparer, documentId, first.id, { expectedVersion: gone.version, commandId: randomUUID() }, at('2026-08-07')))).toBe('ERP_BENEFIT_NOTHING_TO_FILE');
    });

    it('can be prepared again when its draft was discarded, and warns once the day passed', async () => {
        const { documentId } = await accepted('Жана Синтетична Станева');
        const change = await record(documentId, '2026-08-07', OTHER);
        const prepare = () => prepareNoiChangeCertificate(shop.preparer, documentId, change.id, { expectedVersion: change.version, commandId: randomUUID() }, at('2026-08-13'));
        const made = await prepare();
        expect(made.warnings).toEqual(['PAST_DUE']);
        await discardNoiCertificate(shop.preparer, made.id, { expectedVersion: made.version, code: 'PREPARED_IN_ERROR' }, at('2026-08-13'));
        const again = await prepare();
        expect(again.id).not.toBe(made.id);
        expect((await readNoiCertificateContent(shop.signer, again.id, at('2026-08-13'))).content.change).toMatchObject({ kinds: ['OTHER'], received: { logNumber: 'ВХ-41', presentedOn: '2026-08-07' } });
    });

    it('is kept by the database as it was recorded', async () => {
        const { documentId } = await accepted('Зоя Синтетична Ангелова');
        const { id } = await record(documentId, '2026-08-07', OTHER);
        await expect(prisma.$executeRaw`UPDATE "ErpBenefitChange" SET "receivedOn" = '2026-08-06' WHERE "id" = ${id}`).rejects.toThrow(/ERP_/);
        const [raw] = await prisma.$queryRaw<{ benefitChangeDetails: string }[]>`SELECT "benefitChangeDetails" FROM "ErpBenefitChange" WHERE "id" = ${id}`;
        expect(raw.benefitChangeDetails).toMatch(/^v2:/);
    });
});

describe('the log of papers', () => {
    it('lists every paper and every declaration of a change by the day it came, never what somebody has', async () => {
        const { documentId, person } = await accepted('Ива Синтетична Борисова');
        await record(documentId, '2026-08-07', OTHER);
        // Found by the employer itself: no paper came.
        await record(documentId, '2026-08-07', { ...OTHER, logNumber: null });
        const input = { bookId: shop.ws.bookId, year: 2026 };
        const { rows, truncated } = await readBenefitPaperLog(shop.preparer, input, at('2026-08-07'));
        expect(truncated).toBe(false);
        expect(rows.map((r) => r.receivedOn)).toEqual(rows.map((r) => r.receivedOn).sort());
        const mine = rows.filter((r) => r.documentId === documentId);
        expect(mine.map((r) => [r.kind, r.logNumber, r.receivedOn, r.dueOn])).toEqual([['SICK_NOTE', 'IN-SYN-17', '2026-08-03', '2026-09-10'], ['CHANGE_DECLARATION', 'ВХ-41', '2026-08-07', '2026-08-12']]);
        expect(mine[0].acceptedReference).toMatch(/^SYN-IN-/);
        expect(JSON.stringify(rows)).not.toMatch(/SICKNESS|обстоятелство/);
        const { csv, filename } = await exportBenefitPaperLog(shop.preparer, input, 'bg', at('2026-08-07'));
        expect(filename).toBe('noi-papers-2026.csv');
        expect(csv).toContain(person.name);
        expect(csv).toContain('декларация за промяна');
        expect((await readBenefitPaperLog(shop.preparer, { ...input, year: 2025 }, at('2026-08-07'))).rows).toEqual([]);
        expect(await prisma.auditLog.count({ where: { tenantId: shop.ws.tenantId, action: 'ERP_BENEFIT_LOG_READ' } })).toBe(3);
        // Employment records alone do not open it.
        await expect(readBenefitPaperLog(shop.hr, input, at('2026-08-07'))).rejects.toMatchObject({ status: 403 });
    });
});

it('sends what НОИ accepted before the files existed to be corrected by hand, and drafts nothing that could not be filed', async () => {
    const { documentId, certificateId } = await accepted('Стара Синтетична');
    const stored = await runInTenantContext(shop.signer, (db) => readStoredCertificateInTx(db, shop.signer.tenantId, certificateId));
    const content = { ...stored.content, person: { ...stored.content.person, city: undefined } } as unknown as StoredCertificate['content'];
    await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.erpNoiCertificate.update({ where: { id: certificateId }, data: { certificatePayload: JSON.stringify({ ...stored, content }), contentHash: contentDigest(content) } });
    });
    const d = await readBenefitDocument(shop.preparer, documentId, NOW);
    const command = { expectedVersion: d.version, commandId: randomUUID() };
    expect(await reasonOf(prepareNoiCertificate(shop.preparer, documentId, { ...command, recordCode: 'DELETE' }, NOW))).toBe('ERP_BENEFIT_FILED_BEFORE');
    const change = await record(documentId, '2026-08-07', OTHER);
    expect(await reasonOf(prepareNoiChangeCertificate(shop.preparer, documentId, change.id, { expectedVersion: change.version, commandId: randomUUID() }, at('2026-08-07')))).toBe('ERP_BENEFIT_FILED_BEFORE');
    expect(await prisma.erpNoiCertificate.count({ where: { documentId } })).toBe(1);
});
