/**
 * The end of a year (Inflect Business P35), against the real database: the
 * count, the statistics' activity report with its number and its one
 * correction, the owner's decision and the two ways the statements reach the
 * register. Synthetic company, no live service.
 *
 * The year is `companyYear` of the statements fixture, a hundred times larger
 * where whole thousands matter: 100,000.00 of capital, 80,000.00 of sales.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { command, line, sha, statementsFixture, type StatementsCompany } from '../helpers/erp-statements-fixture';
import { activityNumberFor, approvedWorksheet, proofOf } from '../helpers/erp-year-end';
import { runInTenantContext } from '@/lib/db-context';
import { setErpCitFacts } from '@/app-layer/usecases/erp/cit/facts';
import { invalidateStatementsInTx } from '@/app-layer/usecases/erp/statements/invalidate';
import { prepareErpPublicationPackage, recordErpPublicationFiled, withdrawErpPublicationPackage } from '@/app-layer/usecases/erp/statements/publication';
import { recordErpStatementSignature } from '@/app-layer/usecases/erp/statements/signatures';
import {
    decideErpActivityReport, getErpActivityReport, getErpActivityReportCsv, keepErpActivityReport, prepareErpActivityReport, recordErpActivityNumber, recordErpActivityReportFiled,
    submitErpActivityReport, withdrawErpActivityReport,
} from '@/app-layer/usecases/erp/year-end/activity-reports';
import { activityDutyInTx } from '@/app-layer/usecases/erp/year-end/activity-standing';
import { decideErpYearInventory, stateErpYearInventory } from '@/app-layer/usecases/erp/year-end/inventories';
import { getErpYearEnd } from '@/app-layer/usecases/erp/year-end/overview';
import { recordErpOwnerDecision, removeErpOwnerDecision } from '@/app-layer/usecases/erp/year-end/owner-decisions';
import { INVENTORY_AREAS } from '@/lib/erp/year-end/rules';

// Publishing statements is held back in production; what is behind that stop is tried here.
jest.mock('@/lib/erp/statements/publication-brake', () => ({ ERP_PUBLICATION_ACTIVE: true }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpye', { explicitT1: true });
const f = statementsFixture(prisma, w);

beforeAll(() => w.setUp());
afterAll(async () => {
    await f.tearDown();
    await prisma.$disconnect();
});

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(new Date());
/** What the accounts do not say: a limited company's capital, services, money at a bank. */
const STATED = { '05120': { now: '100' }, '15130': { now: '80' }, '03413': { now: '100' }, '10411': { now: '10' } };
const entry = (m: string, debit: string, credit: string, amount: string): [string, ReturnType<typeof line>[]] => [m, [line(debit, 'DEBIT', amount), line(credit, 'CREDIT', amount)]];

/** Closed, with statements two people approved: assets 140,000.00, a result of 36,000.00. */
async function finished(): Promise<StatementsCompany> {
    const c = await f.company();
    for (const [day, lines] of [
        entry('2026-01-10', '503', '101', '100000.00'), entry('2026-03-05', '204', '503', '50000.00'), entry('2026-06-15', '503', '702', '80000.00'), entry('2026-06-30', '602', '503', '30000.00'),
        entry('2026-12-31', '603', '204', '10000.00'), entry('2026-12-31', '609', '452', '4000.00'),
    ]) await c.post(day, lines);
    await f.transferResult(c, [line('702', 'DEBIT', '80000.00'), line('602', 'CREDIT', '30000.00'), line('603', 'CREDIT', '10000.00'), line('609', 'CREDIT', '4000.00'), line('123', 'CREDIT', '36000.00')]);
    await f.closeYear(c);
    await f.profile(c);
    return c;
}
/** The statements are taken back as an approved reopening takes them, changed by an entry, and approved again. */
async function corrected(c: StatementsCompany, amount: string) {
    await f.reopenMonth(c, '2026-12');
    await runInTenantContext(c.owner, (db) => invalidateStatementsInTx(db, c.owner, c.bookId, { periodCode: '2026-12', why: 'PERIOD_REOPENED' }));
    await c.post(...entry('2026-12-20', '503', '702', amount));
    await f.closeYear(c);
    return f.approved(c);
}
const filing = (incomingNumber: string, filedOn = today()) => ({ incomingNumber, filedOn, proof: proofOf('DMS-NSI-1') });
const sheet = (c: StatementsCompany, details: unknown, corrects?: string) => prepareErpActivityReport(c.owner, c.bookId, { commandId: command(), fiscalYear: 2026, details, ...(corrects ? { corrects } : {}) });

describe('the activity report', () => {
    it('is a worksheet two people settle, then a number', async () => {
        const c = await finished();
        expect(await reasonOf(sheet(c, STATED))).toBe('ERP_ACTIVITY_STATEMENTS_MISSING');
        await f.approved(c);
        expect(await reasonOf(prepareErpActivityReport(c.owner, c.bookId, { commandId: command(), fiscalYear: 2027, details: {} }))).toBe('ERP_ACTIVITY_FORM_UNKNOWN');
        for (const wrong of [{ '15100': { now: '80' } }, { '15130': { now: '80.5' } }, { '15130': { now: '-1' } }]) expect(await reasonOf(sheet(c, wrong))).toBe('ERP_FIELD_INVALID');

        // What nobody split stops the worksheet; a new draft takes the place of the old one.
        const open = await sheet(c, {});
        expect(open.findings.filter((x) => x.severity === 'BLOCKER').map((x) => x.subject)).toEqual(expect.arrayContaining(['05100', '15100', '03400', '10400']));
        expect(await reasonOf(submitErpActivityReport(c.owner, c.bookId, open.id, { expectedVersion: 1 }))).toBe('ERP_ACTIVITY_BLOCKED');
        const input = { commandId: command(), fiscalYear: 2026, details: STATED };
        const made = await prepareErpActivityReport(c.owner, c.bookId, input);
        expect(made).toMatchObject({ revision: 2, reportStatus: 'DRAFT', blockerCount: 0 });
        expect(await prepareErpActivityReport(c.owner, c.bookId, input)).toMatchObject({ id: made.id, replayed: true });
        expect(await reasonOf(prepareErpActivityReport(c.owner, c.bookId, { ...input, details: {} }))).toBe('ERP_COMMAND_REUSED');
        expect((await getErpActivityReport(c.reader, c.bookId, open.id))).toMatchObject({ reportStatus: 'WITHDRAWN', closedCode: 'REPLACED' });
        const at = (code: string) => made.content?.figures.find((x) => x.code === code)?.now;
        expect(['04500', '08500', '13000', '14100', '14400', '15100'].map(at)).toEqual(['140', '140', '40', '40', '36', '80']);

        const sent = await submitErpActivityReport(c.owner, c.bookId, made.id, { expectedVersion: 1 });
        expect(await reasonOf(decideErpActivityReport(c.owner, c.bookId, made.id, { expectedVersion: sent.version, decision: 'APPROVE' }))).toBe('ERP_ACTIVITY_SELF_APPROVAL');
        expect(await reasonOf(decideErpActivityReport(c.clerk, c.bookId, made.id, { expectedVersion: sent.version, decision: 'APPROVE' }))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        expect(await reasonOf(recordErpActivityReportFiled(c.owner, c.bookId, made.id, { expectedVersion: sent.version, ...filing('SYN-1') }))).toBe('ERP_ACTIVITY_STATE');
        const ok = await decideErpActivityReport(c.controller, c.bookId, made.id, { expectedVersion: sent.version, decision: 'APPROVE' });
        expect(await reasonOf(recordErpActivityReportFiled(c.clerk, c.bookId, ok.id, { expectedVersion: ok.version, ...filing('SYN-1') }))).toBe('ERP_FILINGS_MANAGE_REQUIRED');
        expect(await reasonOf(recordErpActivityReportFiled(c.owner, c.bookId, ok.id, { expectedVersion: ok.version, ...filing('<b>') }))).toBe('ERP_FIELD_INVALID');
        const duty = () => runInTenantContext(c.owner, (db) => activityDutyInTx(db, w.T1, c.bookId, 2026));
        expect(await duty()).toMatchObject({ standing: 'OPEN' });
        const filed = await recordErpActivityReportFiled(c.owner, c.bookId, ok.id, { expectedVersion: ok.version, ...filing('SYN-1') });
        expect(filed).toMatchObject({ reportStatus: 'FILED', incomingNumber: 'SYN-1', toCorrect: false, integrity: 'VERIFIED' });
        expect(await duty()).toMatchObject({ standing: 'DONE', reference: 'SYN-1', toCorrect: false });
        expect((await getErpActivityReportCsv(c.reader, c.bookId, ok.id, 'bg')).bytes.toString('utf8')).toContain('15100');

        const view = await getErpYearEnd(c.reader, c.bookId, 2026);
        expect(view).toMatchObject({ noActivity: false, taxReturn: null, activityReport: { items: [{ id: ok.id, can: { withdrawNumber: false } }, {}], can: { prepare: false, recordNumber: false } } });
        expect(await reasonOf(getErpYearEnd(await w.ctxOf(w.T2, 'owner2'), c.bookId, 2026))).toBe('status-404');
        expect(await reasonOf(getErpActivityReport(await w.ctxOf(w.T2, 'owner2'), c.bookId, ok.id))).toBe('status-404');
        // What was filed stays as it was, past the application as well.
        await expect(prisma.erpActivityReport.updateMany({ where: { id: ok.id }, data: { incomingNumber: 'OTHER', version: { increment: 1 } } })).rejects.toThrow(/ERP_ACTIVITY/);
        await expect(runInTenantContext(c.owner, (db) => db.erpActivityReport.deleteMany({ where: { id: ok.id } }))).rejects.toThrow(/permission denied/);
    });

    it('is corrected once, or kept when no figure moved', async () => {
        const c = await finished();
        await f.approved(c);
        const ok = await approvedWorksheet(c, STATED);
        const filed = await recordErpActivityReportFiled(c.owner, c.bookId, ok.id, { expectedVersion: ok.version, ...filing('SYN-1') });
        expect(await reasonOf(sheet(c, STATED))).toBe('ERP_ACTIVITY_ALREADY_FILED');

        // 4.00 of sales moves no whole thousand.
        await corrected(c, '4.00');
        const marked = await getErpActivityReport(c.controller, c.bookId, filed.id);
        expect(marked).toMatchObject({ reportStatus: 'FILED', toCorrect: true, incomingNumber: 'SYN-1', can: { keep: true } });
        expect(await reasonOf(keepErpActivityReport(c.clerk, c.bookId, filed.id, { expectedVersion: marked.version, code: 'NO_FIGURE_CHANGED' }))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        expect(await keepErpActivityReport(c.controller, c.bookId, filed.id, { expectedVersion: marked.version, code: 'NO_FIGURE_CHANGED' })).toMatchObject({ toCorrect: false, keptCode: 'NO_FIGURE_CHANGED' });

        // 2,000.00 does. The report has to be corrected, and only once.
        await corrected(c, '2000.00');
        const again = await getErpActivityReport(c.controller, c.bookId, filed.id);
        expect(again).toMatchObject({ toCorrect: true, keptCode: null });
        expect(await reasonOf(keepErpActivityReport(c.controller, c.bookId, filed.id, { expectedVersion: again.version, code: 'NO_FIGURE_CHANGED' }))).toBe('ERP_ACTIVITY_FIGURES_DIFFER');
        const number = (incomingNumber: string, filedOn: string, corrects: string, now = filedOn) =>
            recordErpActivityNumber(c.owner, c.bookId, { commandId: command(), fiscalYear: 2026, ...filing(incomingNumber, filedOn), corrects }, new Date(`${now}T20:00:00Z`));
        // The report was filed on the day this runs; the window of the law is asked about its own dates.
        await prisma.$transaction([
            prisma.$executeRaw`SET LOCAL session_replication_role = replica`, prisma.$executeRaw`UPDATE "ErpActivityReport" SET "filedOn" = '2027-06-20' WHERE "id" = ${filed.id}`,
        ]);
        expect(await reasonOf(number('SYN-2', '2027-10-01', filed.id))).toBe('ERP_ACTIVITY_CORRECTION_CLOSED');
        expect(await reasonOf(number('SYN-2', '2027-06-19', filed.id))).toBe('ERP_FIELD_INVALID');
        const second = await number('SYN-2', '2027-09-30', filed.id);
        expect(second).toMatchObject({ reportKind: 'OUTSIDE', reportStatus: 'FILED', correctsReportId: filed.id, content: null });
        expect(await getErpActivityReport(c.reader, c.bookId, filed.id)).toMatchObject({ reportStatus: 'SUPERSEDED', closedCode: 'CORRECTED', incomingNumber: 'SYN-1' });
        expect(await reasonOf(number('SYN-3', '2027-09-30', second.id))).toBe('ERP_ACTIVITY_CORRECTION_TAKEN');
        expect(await reasonOf(getErpActivityReportCsv(c.reader, c.bookId, second.id, 'en'))).toBe('status-404');
        // A number entered by mistake is taken back, and stays readable.
        expect(await withdrawErpActivityReport(c.owner, c.bookId, second.id, { expectedVersion: 1, code: 'RECORDED_IN_ERROR' })).toMatchObject({ reportStatus: 'WITHDRAWN', incomingNumber: 'SYN-2' });
    });

    it('is not owed for a year with no activity', async () => {
        const c = await f.company();
        await setErpCitFacts(c.owner, { bookId: c.bookId, taxYear: 2026, activity: 'NONE', lossElection: null, advanceRegime: null, overpaidUse: null, expectedVersion: 0 });
        expect(await reasonOf(activityNumberFor(c.owner, c.bookId))).toBe('ERP_ACTIVITY_NOT_OWED');
        expect(await getErpYearEnd(c.reader, c.bookId, 2026)).toMatchObject({ noActivity: true });
        expect(await runInTenantContext(c.owner, (db) => activityDutyInTx(db, w.T1, c.bookId, 2026))).toMatchObject({ standing: 'NOT_OWED' });
    });
});

describe('the yearly count', () => {
    it('is stated by one person, confirmed by another, and replaced by a later one', async () => {
        const c = await finished();
        const areas = INVENTORY_AREAS.map((area) => ({ area, outcome: area === 'STOCK' ? 'NOTHING_HELD' : 'AGREES' }));
        const counted = { commandId: command(), fiscalYear: 2026, kind: 'COUNTED' as const, countedOn: '2026-12-31', areas, proof: proofOf('DMS-COUNT-1') };
        const state = (over: Partial<typeof counted> = {}, now = new Date('2027-01-20T09:00:00Z')) => stateErpYearInventory(c.owner, c.bookId, { ...counted, commandId: command(), ...over }, now);
        expect(await reasonOf(state({ areas: areas.slice(1) }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(state({ fiscalYear: 2025, countedOn: '2025-12-31' }))).toBe('ERP_FIELD_INVALID');
        // The exemption is read against sales the books state: 80,000.00 is under 130,000.00.
        const small = () => stateErpYearInventory(c.owner, c.bookId, { commandId: command(), fiscalYear: 2026, kind: 'EXEMPT_SMALL', proof: proofOf('DMS-MEMO-1') });
        expect(await reasonOf(small())).toBe('ERP_INVENTORY_SALES_UNKNOWN');
        await f.approved(c);
        const exempt = await small();
        expect(exempt).toMatchObject({ inventoryKind: 'EXEMPT_SMALL', netSalesMinor: '8000000', inventoryStatus: 'PROPOSED' });
        expect(await reasonOf(state())).toBe('ERP_INVENTORY_IN_REVIEW');
        expect(await reasonOf(decideErpYearInventory(c.owner, c.bookId, exempt.id, { expectedVersion: 1, decision: 'APPROVE' }))).toBe('ERP_INVENTORY_SELF_APPROVAL');
        await decideErpYearInventory(c.controller, c.bookId, exempt.id, { expectedVersion: 1, decision: 'APPROVE' });
        const count = await state();
        await decideErpYearInventory(c.controller, c.bookId, count.id, { expectedVersion: 1, decision: 'APPROVE' });
        expect((await getErpYearEnd(c.reader, c.bookId, 2026)).inventory).toMatchObject({ items: [{ id: count.id, inventoryStatus: 'APPROVED' }, { id: exempt.id, inventoryStatus: 'REPLACED' }], exempt: true, can: { state: false } });
    });

    it('is owed above the limit', async () => {
        const c = await finished();
        await f.approved(c);
        await corrected(c, '50000.01');
        expect(await reasonOf(stateErpYearInventory(c.owner, c.bookId, { commandId: command(), fiscalYear: 2026, kind: 'EXEMPT_SMALL', proof: proofOf('DMS-MEMO-1') }))).toBe('ERP_INVENTORY_NOT_EXEMPT');
    });
});

describe('the owner\'s decision', () => {
    it('places the whole result of the approved statements, posts nothing, and is outdated once they change', async () => {
        const c = await finished();
        const decide = (allocations: { code: string; minor: string }[]) => recordErpOwnerDecision(c.owner, c.bookId, { commandId: command(), fiscalYear: 2026, decidedOn: today(), allocations, proof: proofOf('DMS-DECISION-1') });
        const all = [{ code: 'DIVIDEND', minor: '3000000' }, { code: 'RESERVES', minor: '600000' }];
        expect(await reasonOf(decide(all))).toBe('ERP_OWNER_DECISION_STATEMENTS_MISSING');
        await f.approved(c);
        expect(await reasonOf(decide(all.slice(1)))).toBe('ERP_OWNER_DECISION_PARTS');
        expect(await reasonOf(decide([{ code: 'CARRIED_FORWARD', minor: '3600000' }]))).toBe('ERP_OWNER_DECISION_PARTS');
        const journals = await prisma.erpJournal.count({ where: { bookId: c.bookId } });
        const made = await decide(all);
        expect(made).toMatchObject({ decisionNo: 1, resultMinor: '3600000', allocations: all });
        expect(await prisma.erpJournal.count({ where: { bookId: c.bookId } })).toBe(journals);
        expect(await reasonOf(decide(all))).toBe('ERP_OWNER_DECISION_EXISTS');
        await corrected(c, '100.00');
        expect((await getErpYearEnd(c.owner, c.bookId, 2026)).ownerDecision).toMatchObject({ items: [{ id: made.id, outdated: true, can: { remove: true } }], result: { minor: '3610000' } });
        await removeErpOwnerDecision(c.owner, c.bookId, made.id, { expectedVersion: 1 });
        expect(await decide([{ code: 'RETAINED', minor: '3610000' }])).toMatchObject({ decisionNo: 2 });
    });
});

describe('the way to the register', () => {
    it('is named, needs the report where the statistics institute makes the statements, and takes two packages', async () => {
        const c = await finished();
        const signed = async (set: { id: string; contentHash: string }) => {
            for (const signerRole of ['PREPARER', 'MANAGER'] as const) {
                await recordErpStatementSignature(c.owner, c.bookId, set.id, { signerRole, contentHash: set.contentHash, signedOn: today(), evidenceReference: `DMS-${signerRole}`, evidenceSha256: sha(signerRole) });
            }
            return set.id;
        };
        const pack = (setId: string, route?: 'GENERATED_BY_NSI' | 'ATTACHED') => prepareErpPublicationPackage(c.owner, c.bookId, {
            commandId: command(), setId, ...(route ? { route } : {}), adoption: { ...proofOf('DMS-ADOPT-1'), adoptedOn: today() }, representative: proofOf('DMS-POWER-1'),
            attachments: [{ component: 'NOTES', ...proofOf('DMS-NOTES-1') }, { component: 'ACTIVITY_REPORT', ...proofOf('DMS-REPORT-1') }],
        });
        const first = await signed(await f.approved(c));
        expect(await reasonOf(pack(first))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(pack(first, 'GENERATED_BY_NSI'))).toBe('ERP_PUBLICATION_REPORT_MISSING');
        await activityNumberFor(c.owner, c.bookId);
        const one = await pack(first, 'GENERATED_BY_NSI');
        expect(one.manifest).toMatchObject({ application: null, route: 'GENERATED_BY_NSI', activityReport: { incomingNumber: 'SYN-2026-1' } });
        await recordErpPublicationFiled(c.owner, c.bookId, one.id, { expectedVersion: 1, externalReference: 'SYN-P-1', filedOn: today() });

        const second = await signed(await corrected(c, '3000.00'));
        expect(await reasonOf(pack(second, 'GENERATED_BY_NSI'))).toBe('ERP_PUBLICATION_REPORT_TO_CORRECT');
        const spare = await pack(second, 'ATTACHED');
        await withdrawErpPublicationPackage(c.owner, c.bookId, spare.id, { expectedVersion: 1, code: 'OTHER' });
        const two = await pack(second, 'ATTACHED');
        await recordErpPublicationFiled(c.owner, c.bookId, two.id, { expectedVersion: 1, externalReference: 'SYN-P-2', filedOn: today() });
        const third = await signed(await corrected(c, '1000.00'));
        expect(await reasonOf(pack(third, 'ATTACHED'))).toBe('ERP_PUBLICATION_LIMIT');
    });
});
