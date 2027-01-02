/**
 * FORMS 1 AND 6 FROM PAYROLL TO THE AUTHORITY'S ANSWER AND BACK (Inflect
 * Business P24), against the real database with synthetic people. The handoff
 * brake is off in production; it is released here, and nothing leaves: a
 * person's own handoff and what they read in the portal are recorded.
 *
 * The case at the centre is the plan's own: one employee's record is refused
 * and the rest of the file is taken. Only that employee is corrected and filed
 * again, whoever was accepted keeps the first reference, the original receipt
 * arrives a second time, and the amounts to pay never move.
 */
import { createHash, randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { payrollBrakes } from '../helpers/erp-declaration-brakes';
import { amountsIn, reasonOf, type PaidPerson } from '../helpers/erp-payroll-fixtures';
import { openPayoutShop, type PayoutShop } from '../helpers/erp-payroll-payments';
import { withSeatsFor } from '../helpers/module-seats';
import { approveDeclaration, discardDeclaration, prepareDeclaration, submitDeclaration, type DeclarationReceipt } from '@/app-layer/usecases/erp/hr/declarations/declarations';
import { readFilingChoices } from '@/app-layer/usecases/erp/hr/declarations/choices';
import { handOffAttempts, prepareDeclarationAttempts } from '@/app-layer/usecases/erp/hr/declarations/attempts';
import { readDeclarationEmployer, saveDeclarationEmployer, saveDeclarationName } from '@/app-layer/usecases/erp/hr/declarations/details';
import { keepProtocol, readProtocol } from '@/app-layer/usecases/erp/hr/declarations/outcomes';
import { proposeDeclarationPayments } from '@/app-layer/usecases/erp/hr/declarations/payments';
import { recordAttemptStep } from '@/app-layer/usecases/erp/hr/declarations/steps';
import { writeDeclarationFile } from '@/app-layer/usecases/erp/hr/declarations/files';
import { downloadOfficialFile } from '@/app-layer/usecases/erp/hr/official-files';
import { EMPTY_EMPLOYER_FILING } from '@/lib/erp/official/employer';
import { D1_TABLE } from '@/lib/erp/official/nap-tables';
import { sha256Hex } from '@/lib/erp/official/open.server';
import { exportDeclarationSheet, readDeclaration, readDeclarationMonth, readDeclarationRecord } from '@/app-layer/usecases/erp/hr/declarations/views';
import { withdrawErpPaymentObligation } from '@/app-layer/usecases/erp/payment-obligations';

jest.mock('@/lib/erp/declarations/brakes', () => require('../helpers/erp-declaration-brakes').mockedBrakes());

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const JULY = '2026-07';
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const cmd = () => randomUUID();

let w: PayoutShop;
let people: PaidPerson[];
let authorityId: string;
beforeAll(async () => {
    w = await openPayoutShop(prisma, 'decl');
    people = [];
    for (const name of ['Synthetic Test Alfa', 'Synthetic Test Bravo', 'Synthetic Test Charlie']) people.push(await w.shop.person(name));
    await w.shop.work(people, JULY);
    await w.shop.approveMonth(JULY);
    await w.shop.pay(JULY);
    await saveDeclarationEmployer(w.clerk, w.bookId, { activityRow: '64', expectedVersion: null });
    authorityId = await w.shop.ws.addAuthority('SOCIAL_INSURANCE_DECLARATION');
});
afterEach(() => { payrollBrakes.dispatch = true; });
afterAll(async () => {
    await prisma.erpDeclarationProtocol.deleteMany({ where: { tenantId: w.tenantId } });
    await prisma.erpOfficialFile.deleteMany({ where: { tenantId: w.tenantId } });
    await prisma.erpDeclarationEmployerDetail.deleteMany({ where: { tenantId: w.tenantId } });
    await prisma.erpInsuredPersonDetail.deleteMany({ where: { tenantId: w.tenantId } });
    await w.close();
    await prisma.$disconnect();
});

// НАП's leave to correct a month: without it these cases would be refused from 1 May 2027, as they run on a real clock.
const prepare = (kind: 'CONTRIBUTIONS' | 'TAX' = 'CONTRIBUTIONS', commandId = cmd()) => prepareDeclaration(w.clerk, { bookId: w.bookId, declarationKind: kind, periodLabel: JULY, permissionReference: 'SYN-PERMISSION', commandId });
async function approved(d: DeclarationReceipt): Promise<DeclarationReceipt> {
    const s = await submitDeclaration(w.clerk, d.id, { expectedVersion: d.version });
    return approveDeclaration(w.approver, d.id, { expectedVersion: s.version, contentHash: s.contentHash, acceptedWarnings: s.warningCodes });
}
const ready = (declarationId: string, commandId = cmd()) => prepareDeclarationAttempts(w.clerk, { declarationId, authorityId, ownerUserId: w.clerk.userId as string, commandId });
async function filedWith(declarationId: string, numbers: Record<string, string>) {
    const { attempts } = await ready(declarationId);
    const handed = await handOffAttempts(w.clerk, { attempts: attempts.map((a) => ({ attemptId: a.id, expectedVersion: a.version })), commandId: cmd() });
    const got = [];
    for (const a of handed.attempts) {
        got.push(await recordAttemptStep(w.clerk, a.id, { step: 'RECEIPT', expectedVersion: a.version, incomingNumber: numbers[a.service], receivedAt: new Date().toISOString(), acquisition: 'PORTAL', commandId: cmd() }));
    }
    return Object.fromEntries(got.map((a) => [a.service, a]));
}
const decide = (attempt: { id: string; version: number }, outcome: 'ACCEPTED' | 'PARTLY_ACCEPTED' | 'REJECTED', more: { codes?: string[]; records?: Array<{ recordId: string; outcome: 'ACCEPTED' | 'REJECTED'; codes?: string[] }> } = {}) =>
    recordAttemptStep(w.clerk, attempt.id, { step: 'DECISION', expectedVersion: attempt.version, outcome, decidedAt: new Date().toISOString(), acquisition: 'PORTAL', noticeSha256: sha('notice'), commandId: cmd(), ...more });
const payments = async () => (await prisma.erpPaymentObligation.findMany({ where: { tenantId: w.tenantId }, orderBy: { id: 'asc' }, select: { id: true, version: true, obligationStatus: true, amountMinor: true } }));

it('one rejection repeats no accepted filing and no payment', async () => {
    // ── First attempt ────────────────────────────────────────────────────
    const command = cmd();
    const asks = await Promise.all([prepare('CONTRIBUTIONS', command), prepare('CONTRIBUTIONS', command)]);
    expect(asks.map((r) => r.replayed).sort()).toEqual([false, true]);
    expect(await reasonOf(prepare())).toBe('ERP_DECLARATION_OPEN');
    const d = asks[0];
    expect(d.blockerCount).toBe(0);
    const sent = await submitDeclaration(w.clerk, d.id, { expectedVersion: 1 });
    const asked = { expectedVersion: sent.version, contentHash: sent.contentHash, acceptedWarnings: sent.warningCodes };
    expect(sent.warningCodes).toEqual(['OVERDUE']);
    expect(await reasonOf(approveDeclaration(w.clerk, d.id, asked))).toBe('ERP_DECLARATION_SAME_PERSON');
    expect(await reasonOf(approveDeclaration(w.approver, d.id, { ...asked, acceptedWarnings: [] }))).toBe('ERP_DECLARATION_WARNINGS_NOT_ACCEPTED');
    expect(await reasonOf(ready(d.id))).toBe('ERP_DECLARATION_NOT_APPROVED');
    await approveDeclaration(w.approver, d.id, asked);
    // Nobody answers for a filing without a seat, where ERP is bought by the seat (#6939).
    expect(await withSeatsFor(prisma, w.tenantId, 'ERP', [w.approver.userId as string], () => reasonOf(ready(d.id)))).toBe('ERP_PERSON_WITHOUT_SEAT');
    expect((await approveDeclaration(w.approver, d.id, asked)).replayed).toBe(true);

    // What the month owes is asked for once, and somebody else approves it.
    const payeeId = await w.payee('TAX_AUTHORITY');
    await proposeDeclarationPayments(w.clerk, d.id, { payeeId, commandId: cmd() });
    for (const o of await payments()) await w.approve(o.id);
    const owed = await payments();
    expect(owed).toHaveLength(3);

    const first = await filedWith(d.id, { NAP_D1: 'D1-000001', NAP_D6: 'D6-000001' });
    const records = (await readDeclaration(w.clerk, d.id)).records;
    const refused = records.find((r) => r.employmentId === people[1].id)!;
    const results = records.map((r) => ({ recordId: r.id, outcome: r.id === refused.id ? 'REJECTED' as const : 'ACCEPTED' as const, codes: r.id === refused.id ? ['E-104'] : [] }));
    expect(await reasonOf(decide(first.NAP_D1, 'PARTLY_ACCEPTED', { records: results.slice(1) }))).toBe('ERP_DECLARATION_RECORD_RESULTS');
    expect(await reasonOf(decide(first.NAP_D6, 'PARTLY_ACCEPTED'))).toBe('ERP_FIELD_INVALID');
    const partly = await decide(first.NAP_D1, 'PARTLY_ACCEPTED', { records: results });
    expect(partly.refileDueOn).not.toBeNull();
    // One form is decided. The declaration waits for the other.
    // Both forms have their numbers by now: the authority has them, and nothing is settled yet.
    const waiting = await readDeclaration(w.clerk, d.id);
    expect(waiting).toMatchObject({ outcome: null, numbered: true });
    expect(waiting.attempts.map((a) => typeof a.ownerName)).toEqual(['string', 'string']);
    await decide(first.NAP_D6, 'ACCEPTED');
    const settled = await readDeclaration(w.clerk, d.id);
    expect(settled.outcome).toBe('PARTLY_ACCEPTED');
    expect(settled.records.map((r) => [r.employmentId === people[1].id, r.result, r.acceptedReference])).toEqual(
        records.map((r) => (r.id === refused.id ? [true, 'REJECTED', null] : [false, 'ACCEPTED', 'D1-000001'])),
    );
    expect(await payments()).toEqual(owed);

    // The refused person stays visible, with both views of the month beside payroll.
    const between = await readDeclarationMonth(w.clerk, { bookId: w.bookId, declarationKind: 'CONTRIBUTIONS', periodLabel: JULY });
    expect(between.reconciled).toBe(false);
    expect(between.people.filter((p) => p.state !== 'ACCEPTED')).toMatchObject([{ employmentId: people[1].id, state: 'REFUSED', resultCodes: ['E-104'] }]);
    expect(between.liabilities.map((l) => l.difference)).toEqual(['0.00', '0.00', '0.00', '0.00']);

    // ── The correction ───────────────────────────────────────────────────
    await saveDeclarationName(w.clerk, people[1].id, { familyName: 'Bravo', initials: 'ST', expectedVersion: null });
    const again = await approved(await prepare());
    const second = await readDeclaration(w.clerk, again.id);
    expect(second.records.map((r) => [r.employmentId, r.code])).toEqual([[people[1].id, 'INITIAL']]);
    expect(second.columns).toEqual([]);
    const { NAP_D1: refiled } = await filedWith(again.id, { NAP_D1: 'D1-000002' });

    // ── The original receipt arrives again ───────────────────────────────
    const original = { step: 'RECEIPT' as const, expectedVersion: 1, incomingNumber: 'D1-000001', receivedAt: new Date().toISOString(), acquisition: 'EMAIL_NOTICE', commandId: cmd() };
    expect((await recordAttemptStep(w.clerk, first.NAP_D1.id, original)).replayed).toBe(true);
    expect(await reasonOf(recordAttemptStep(w.clerk, refiled.id, { ...original, expectedVersion: refiled.version, commandId: cmd() }))).toBe('ERP_DECLARATION_NUMBER_USED');
    await decide(refiled, 'ACCEPTED');

    // ── After recovery ───────────────────────────────────────────────────
    const after = await readDeclarationMonth(w.clerk, { bookId: w.bookId, declarationKind: 'CONTRIBUTIONS', periodLabel: JULY });
    expect(after.reconciled).toBe(true);
    expect(Object.fromEntries(after.people.map((p) => [p.employmentId, p.acceptedReference]))).toEqual({ [people[0].id]: 'D1-000001', [people[1].id]: 'D1-000002', [people[2].id]: 'D1-000001' });
    expect(after.liabilities.map((l) => [l.payroll === l.acceptedRecords, l.payroll === l.acceptedColumns])).toEqual([[true, true], [true, true], [true, true], [true, true]]);
    // The second declaration owes the same whole, so asking again asks for nothing.
    const { results: asksAgain } = await proposeDeclarationPayments(w.clerk, again.id, { payeeId, commandId: cmd() });
    expect([...new Set(asksAgain.map((r) => r.outcome))].sort()).toEqual(['COVERED', 'NOTHING_DUE']);
    expect(await payments()).toEqual(owed);
    expect(await reasonOf(prepare())).toBe('ERP_DECLARATION_NOTHING_TO_DECLARE');
    // Two filing histories, whole.
    expect(await prisma.erpDeclarationAttempt.findMany({ where: { tenantId: w.tenantId }, orderBy: { incomingNumber: 'asc' }, select: { incomingNumber: true, attemptStatus: true } })).toEqual([
        { incomingNumber: 'D1-000001', attemptStatus: 'PARTLY_ACCEPTED' }, { incomingNumber: 'D1-000002', attemptStatus: 'ACCEPTED' }, { incomingNumber: 'D6-000001', attemptStatus: 'ACCEPTED' },
    ]);
});

it('withheld tax is its own declaration, by the month it was withheld in', async () => {
    const d = await approved(await prepare('TAX'));
    const view = await readDeclaration(w.clerk, d.id);
    expect([view.recordCount, view.columnCount, view.dueOn, view.columns[0].paymentCode, view.columns[0].day]).toEqual([0, 1, '2026-08-25', '8', '2026-07-31']);

    // Paused, nothing is handed off, and the attempt stays where it was.
    const { attempts: [a] } = await ready(d.id);
    payrollBrakes.dispatch = false;
    expect(await reasonOf(handOffAttempts(w.clerk, { attempts: [{ attemptId: a.id, expectedVersion: a.version }], commandId: cmd() }))).toBe('ERP_DECLARATION_DISPATCH_PAUSED');
    payrollBrakes.dispatch = true;
    const command = cmd();
    const off = () => handOffAttempts(w.clerk, { attempts: [{ attemptId: a.id, expectedVersion: a.version }], commandId: command });
    // Whoever answers for it already hands it off also when their seat went (#6939).
    const clicks = await withSeatsFor(prisma, w.tenantId, 'ERP', [w.approver.userId as string], () => Promise.all([off(), off()]));
    expect(clicks.map((c) => c.replayed).sort()).toEqual([false, true]);
    expect(await prisma.erpDeclarationAttemptEvent.count({ where: { attemptId: a.id, eventKind: 'HANDED_OFF' } })).toBe(1);

    // In doubt, it is never sent again, and only the portal's own list says nothing arrived.
    const lost = await recordAttemptStep(w.clerk, a.id, { step: 'UNCERTAIN', expectedVersion: 2, code: 'CONNECTION_LOST', commandId: cmd() });
    expect(lost.status).toBe('UNKNOWN');
    expect(await reasonOf(ready(d.id))).toBe('ERP_DECLARATION_ATTEMPT_OPEN');
    expect(await reasonOf(recordAttemptStep(w.clerk, a.id, { step: 'NOT_SENT', expectedVersion: 3, code: 'NOT_SUBMITTED', evidenceSha256: sha('list'), commandId: cmd() }))).toBe('ERP_DECLARATION_NOT_SENT_CODE');
    expect(await reasonOf(recordAttemptStep(w.clerk, a.id, { step: 'NOT_SENT', expectedVersion: 3, code: 'NOT_IN_PORTAL', commandId: cmd() }))).toBe('ERP_DECLARATION_EVIDENCE_REQUIRED');
    await recordAttemptStep(w.clerk, a.id, { step: 'NOT_SENT', expectedVersion: 3, code: 'NOT_IN_PORTAL', evidenceSha256: sha('list'), commandId: cmd() });
    const { NAP_D6: tried } = await filedWith(d.id, { NAP_D6: 'D6-000009' });
    expect(tried.attemptNo).toBe(2);
    await decide(tried, 'REJECTED', { codes: ['E-7'] });
    const refused = await readDeclaration(w.clerk, d.id);
    expect([refused.outcome, refused.columns[0].result, refused.columns[0].resultCodes, refused.can.prepareAgain]).toEqual(['REJECTED', 'REJECTED', ['E-7'], true]);

    // Refused, it is prepared again whole, and put aside while nothing of it was sent.
    const again = await prepare('TAX');
    expect((await readDeclaration(w.clerk, again.id)).columns[0]).toMatchObject({ code: 'REGULAR', paymentCode: '8' });
    const aside = await discardDeclaration(w.clerk, again.id, { expectedVersion: 1, discardCode: 'PREPARED_IN_ERROR' });
    expect(aside.status).toBe('DISCARDED');
});

it('keeps a protocol as it came, once, and says who read what', async () => {
    const a = await prisma.erpDeclarationAttempt.findFirstOrThrow({ where: { tenantId: w.tenantId, incomingNumber: 'D1-000001' } });
    const contentBase64 = Buffer.from('Synthetic protocol for D1-000001').toString('base64');
    const kept = await keepProtocol(w.clerk, a.id, { contentBase64, mediaType: 'text/plain' });
    expect(await keepProtocol(w.clerk, a.id, { contentBase64, mediaType: 'text/plain' })).toMatchObject({ id: kept.id, replayed: true });
    expect((await readProtocol(w.clerk, a.id, kept.id)).bytes.toString()).toBe('Synthetic protocol for D1-000001');
    const [row] = await prisma.$queryRaw<Array<{ protocolBase64: string }>>`SELECT "protocolBase64" FROM "ErpDeclarationProtocol" WHERE "id" = ${kept.id}`;
    expect(row.protocolBase64).toMatch(/^v[12]:/);

    const d = a.declarationId as string;
    const record = await readDeclarationRecord(w.clerk, d, (await readDeclaration(w.clerk, d)).records[0].id, 'en');
    expect(record.fields.find((f) => f.item === '6')?.value).toBe('ALFA');
    expect((await exportDeclarationSheet(w.clerk, d, 'D1', 'bg')).csv.trim().split('\n')).toHaveLength(4);
    const trail = await prisma.auditLog.findMany({ where: { tenantId: w.tenantId, entity: 'ErpDeclaration', entityId: d }, select: { action: true } });
    expect(trail.map((t) => t.action)).toEqual(expect.arrayContaining(['ERP_DECLARATION_READ', 'ERP_DECLARATION_RECORD_READ', 'ERP_DECLARATION_SHEET_EXPORTED']));

    // Nothing plain says who somebody is or what they earned.
    const salary = Math.round(Number(record.fields.find((f) => f.item === '21')?.value) * 100);
    expect(salary).toBeGreaterThan(100_000);
    const stored = await prisma.$queryRaw<unknown[]>`SELECT r.*, d."findingsJson", d."contentHash" FROM "ErpDeclarationRecord" r JOIN "ErpDeclaration" d ON d."id" = r."declarationId" WHERE d."id" = ${d}`;
    const audited = await prisma.auditLog.findMany({ where: { tenantId: w.tenantId } });
    for (const text of [JSON.stringify(stored), JSON.stringify(audited)]) expect([amountsIn(text, [salary]), text.includes('ALFA')]).toEqual([[], false]);
});

it('writes the file НАП reads from what was approved, once, and keeps it (P32)', async () => {
    const d = (await prisma.erpDeclarationAttempt.findFirstOrThrow({ where: { tenantId: w.tenantId, incomingNumber: 'D1-000001' } })).declarationId as string;
    const view = await readDeclaration(w.clerk, d);
    const wrote = await writeDeclarationFile(w.clerk, d, 'D1');
    expect(wrote).toMatchObject({ layout: 'NAP_D1', name: 'EMPL2021.TXT', layoutAccepted: false });
    const { bytes } = await downloadOfficialFile(w.clerk, wrote.id);
    expect(sha256Hex(bytes)).toBe(wrote.sha256);
    const lines = bytes.toString('latin1').replace('\x1a', '').split('\r\n').filter(Boolean);
    expect(lines).toHaveLength(view.recordCount);
    expect(lines.every((l) => l.split(',').length === 53 && l.endsWith('"208694564"'))).toBe(true);
    const d6 = await writeDeclarationFile(w.clerk, d, 'D6');
    expect(d6.name).toBe('NRA62007.TXT');

    // Asked again, by two at once too, it is the same file.
    const again = await Promise.all([writeDeclarationFile(w.clerk, d, 'D1'), writeDeclarationFile(w.clerk, d, 'D1')]);
    expect(again.map((f) => f.id)).toEqual([wrote.id, wrote.id]);
    expect((await readDeclaration(w.clerk, d)).files.map((f) => f.id).sort()).toEqual([wrote.id, d6.id].sort());

    // New contact details make a new form 6, beside the one that may have been filed.
    const detail = await readDeclarationEmployer(w.clerk, w.bookId);
    const filing = { ...EMPTY_EMPLOYER_FILING, phone: '02 000 0000', email: 'pay@example.test' };
    expect(await reasonOf(saveDeclarationEmployer(w.clerk, w.bookId, { activityRow: '64', filing: { ...filing, city: 'Sofia' }, expectedVersion: detail.version }))).not.toBeNull();
    await saveDeclarationEmployer(w.clerk, w.bookId, { activityRow: '64', filing, expectedVersion: detail.version });
    expect((await writeDeclarationFile(w.clerk, d, 'D6')).id).not.toBe(d6.id);
    expect((await downloadOfficialFile(w.clerk, d6.id)).bytes.length).toBe(d6.byteLength);

    // It is stored sealed, never changed, and bytes that are not the ones written are not handed out.
    const [row] = await prisma.$queryRaw<Array<{ officialFileBase64: string }>>`SELECT "officialFileBase64" FROM "ErpOfficialFile" WHERE "id" = ${wrote.id}`;
    expect(row.officialFileBase64).toMatch(/^v[12]:/);
    await expect(prisma.$executeRaw`UPDATE "ErpOfficialFile" SET "officialName" = 'OTHER.TXT' WHERE "id" = ${wrote.id}`).rejects.toThrow(/ERP_DECLARATION_FIXED/);
    await expect(prisma.erpOfficialFile.update({ where: { id: wrote.id }, data: { fileSha256: '0'.repeat(64) } })).rejects.toThrow();
    await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.erpOfficialFile.update({ where: { id: d6.id }, data: { officialFileBase64: Buffer.from('altered').toString('base64') } });
    });
    expect(await reasonOf(downloadOfficialFile(w.clerk, d6.id))).toBe('ERP_OFFICIAL_FILE_ALTERED');

    // A layout somebody changed writes nothing, and the files written before stay.
    const field = D1_TABLE.find((f) => f.no === 53)!;
    const size = field.size;
    Object.assign(field, { size: '<=12' });
    try {
        expect(await reasonOf(writeDeclarationFile(w.clerk, d, 'D1'))).toBe('ERP_OFFICIAL_LAYOUT_NOT_PINNED');
    } finally {
        Object.assign(field, { size });
    }
    expect((await downloadOfficialFile(w.clerk, wrote.id)).bytes.equals(bytes)).toBe(true);
    expect(await reasonOf(downloadOfficialFile(w.blind, wrote.id))).not.toBeNull();
    const trail = await prisma.auditLog.findMany({ where: { tenantId: w.tenantId, entity: 'ErpOfficialFile', entityId: wrote.id }, select: { action: true } });
    expect(trail.map((t) => t.action).sort()).toEqual(['ERP_OFFICIAL_FILE_DOWNLOADED', 'ERP_OFFICIAL_FILE_DOWNLOADED', 'ERP_OFFICIAL_FILE_WRITTEN']);
});

it('withdraws what is owed only while no declaration needs it', async () => {
    const [o] = await prisma.erpPaymentObligation.findMany({ where: { tenantId: w.tenantId, obligationStatus: 'APPROVED' }, take: 1 });
    await withdrawErpPaymentObligation(w.clerk, o.id, { expectedVersion: o.version });
    // Nothing about the filing changed because a payment was withdrawn.
    expect((await readDeclarationMonth(w.clerk, { bookId: w.bookId, declarationKind: 'CONTRIBUTIONS', periodLabel: JULY })).reconciled).toBe(true);
});

it('offers a preparer the authorities in force and who may answer for a filing', async () => {
    // Another service's authority is not offered.
    await w.shop.ws.addAuthority('EMPLOYMENT_REGISTER');
    const choices = await readFilingChoices(w.clerk, w.bookId);
    expect(choices.authorities.map((a) => a.id)).toEqual([authorityId]);
    const owners = choices.owners.map((o) => o.userId);
    expect(owners).toContain(w.clerk.userId);
    expect(owners).not.toContain(w.blind.userId);
    expect((await readFilingChoices(w.clerk, w.bookId, new Date(Date.now() + 400 * 86_400_000))).authorities).toEqual([]);
    expect(await reasonOf(readFilingChoices(w.blind, w.bookId))).not.toBeNull();
    // The page says that filing is off, rather than leaving the button out in silence.
    const d = await prisma.erpDeclaration.findFirstOrThrow({ where: { tenantId: w.tenantId }, select: { id: true } });
    expect((await readDeclaration(w.clerk, d.id)).dispatchActive).toBe(true);
    payrollBrakes.dispatch = false;
    expect(await readDeclaration(w.clerk, d.id)).toMatchObject({ dispatchActive: false, can: { handOff: false } });
});
