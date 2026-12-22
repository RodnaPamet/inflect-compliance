/**
 * A PAY RUN, FROM FROZEN INPUTS TO THE LEDGER (Inflect Business P23), against
 * the real database with synthetic people: preparing, submitting, approving
 * and posting, what each refuses, who may read what, and that every act done
 * twice, or by two people at once, has one effect.
 */
import { randomUUID } from 'crypto';
import { Role, type Prisma, type PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { amountsIn, openPayrollShop, PAYROLL_CODES, reasonOf, weekDays, type PaidPerson, type PayrollShop } from '../helpers/erp-payroll-fixtures';
import type { RequestContext } from '@/app-layer/types';
import { reopenTimeMonth } from '@/app-layer/usecases/erp/hr/months';
import { completeErpSalaryInstructions, readSalaryInstructionsForPayment } from '@/app-layer/usecases/erp/hr/payroll/instructions';
import { getErpPayslip, getMyPayslip, listMyPayslips } from '@/app-layer/usecases/erp/hr/payroll/payslips';
import { approveErpPayRun, discardErpPayRun, submitErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-decisions';
import { postErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-posting';
import { compareErpPayRunWithLastMonth, getErpPayRun, listErpPayRuns } from '@/app-layer/usecases/erp/hr/payroll/run-views';
import { prepareErpPayRun, prepareErpPayRunCorrection } from '@/app-layer/usecases/erp/hr/payroll/runs';
import { readApprovedPayrollTotals, readPayRunDeclarationSource } from '@/app-layer/usecases/erp/hr/payroll/shared-totals';
import { verifyErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/verify';
import { runInTenantReadContext } from '@/lib/db-context';
import { encryptField } from '@/lib/security/encryption';
import type { PayrollPostingRole } from '@/lib/erp/payroll/posting';
import type { PayslipFigures } from '@/lib/erp/payroll/types';

const mockBrakes = { prepare: true, payout: true, declarations: true };
jest.mock('@/lib/erp/payroll/brakes', () => ({
    get ERP_PAYROLL_PREPARE_ACTIVE() { return mockBrakes.prepare; },
    get ERP_PAYROLL_PAYOUT_ACTIVE() { return mockBrakes.payout; },
    get ERP_PAYROLL_DECLARATIONS_ACTIVE() { return mockBrakes.declarations; },
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const JULY = '2026-07';
const AUGUST = '2026-08';
/** 1850.00 gross, worked in full, born after 1959, III category: worked out by hand from the published 2026 rates. */
const JULY_SLIP = { cashGrossMinor: 185_000, incomeTaxMinor: 15_951, netPayMinor: 143_556 };

const open: PayrollShop[] = [];
async function shopWith(label: string, people: number): Promise<{ shop: PayrollShop; people: PaidPerson[] }> {
    const shop = await openPayrollShop(prisma, label);
    open.push(shop);
    const made: PaidPerson[] = [];
    for (let i = 0; i < people; i += 1) made.push(await shop.person(`Synthetic Worker ${label} ${i + 1}`));
    return { shop, people: made };
}
async function readyShop(label: string, people = 3) {
    const made = await shopWith(label, people);
    await made.shop.work(made.people, JULY);
    await made.shop.approveMonth(JULY);
    return made;
}
const runRow = (id: string) => prisma.erpPayRun.findUniqueOrThrow({ where: { id } });
const withoutBank = (ctx: RequestContext): RequestContext => ({ ...ctx, appPermissions: { ...ctx.appPermissions, erp: { ...ctx.appPermissions.erp, bank_view: false } } });
const withBank = (ctx: RequestContext): RequestContext => ({ ...ctx, appPermissions: { ...ctx.appPermissions, erp: { ...ctx.appPermissions.erp, bank_view: true } } });
const denials = (shop: PayrollShop, reason: string) =>
    prisma.auditLog.count({ where: { tenantId: shop.ws.tenantId, action: 'AUTHZ_DENIED', detailsJson: { path: ['reason'], equals: reason } } });

afterEach(() => Object.assign(mockBrakes, { prepare: true, payout: true, declarations: true }));
afterAll(async () => {
    for (const s of open) await s.close();
    await prisma.$disconnect();
});

describe('a month, prepared to posted', () => {
    let shop: PayrollShop;
    let people: PaidPerson[];
    let runId: string;
    let journalId: string;

    beforeAll(async () => {
        const accountUserIds: string[] = [];
        shop = await openPayrollShop(prisma, 'pay-path');
        open.push(shop);
        for (const name of ['self', 'colleague']) accountUserIds.push(await shop.ws.addMember(name, Role.EDITOR));
        people = [
            await shop.person('Synthetic First', { accountUserId: accountUserIds[0] }),
            await shop.person('Synthetic Second', { accountUserId: accountUserIds[1] }),
            // The approver is paid by the run they approve.
            await shop.person('Synthetic Approver', { accountUserId: shop.approverId }),
        ];
        await shop.work(people, JULY);
        await shop.approveMonth(JULY);
    });

    it('calculates everybody from frozen inputs, and offers each person only what they may do', async () => {
        const prepared = await shop.prepare(JULY);
        runId = prepared.id;
        expect(prepared).toMatchObject({ runNumber: 1, status: 'PREPARED', version: 1, replayed: false });
        const view = await getErpPayRun(shop.preparer, runId);
        expect(view).toMatchObject({
            periodCode: JULY, runKind: 'REGULAR', rulesetCode: 'BG-2026-01', peopleCount: 3, isolatedCount: 0, reconciled: true, timeCurrent: true,
            missingBankDetails: [], recoveries: [], approverIsPaid: false, needs: { acknowledgeIsolated: false, acknowledgeSmallGroup: false },
            can: { submit: true, discard: true, approve: false, post: false, correct: false },
        });
        expect(view.people.map((p) => [p.name, p.isolation, p.totals])).toEqual(
            people.map((p) => [p.name, null, expect.objectContaining(JULY_SLIP)]));
        expect(view.totals).toMatchObject({ cashGrossMinor: 3 * JULY_SLIP.cashGrossMinor, netPayMinor: 3 * JULY_SLIP.netPayMinor });
        expect((await getErpPayRun(shop.approver, runId)).can).toMatchObject({ submit: true, approve: false });
    });

    it('is approved by somebody who neither prepared nor submitted it, from the figures they read', async () => {
        const prepared = await runRow(runId);
        expect(await reasonOf(submitErpPayRun(shop.preparer, runId, { expectedVersion: 9 }))).toBe('ERP_STALE_VERSION');
        const ask = { expectedVersion: prepared.version, resultsHash: prepared.resultsHash };
        expect(await reasonOf(approveErpPayRun(shop.approver, runId, ask))).toBe('ERP_PAYROLL_RUN_STEP');
        const submitted = await submitErpPayRun(shop.preparer, runId, { expectedVersion: 1 });
        const now = { ...ask, expectedVersion: submitted.version };
        expect(await reasonOf(approveErpPayRun(shop.preparer, runId, now))).toBe('ERP_PAYROLL_SAME_PERSON');
        expect(await denials(shop, 'ERP_PAYROLL_SAME_PERSON')).toBe(1);
        expect(await reasonOf(approveErpPayRun(shop.approver, runId, { ...now, resultsHash: 'a'.repeat(64) }))).toBe('ERP_PAYROLL_RESULTS_CHANGED');
        expect(await reasonOf(postErpPayRun(shop.preparer, runId))).toBe('ERP_PAYROLL_NOT_APPROVED');
        const view = await getErpPayRun(shop.approver, runId);
        expect(view).toMatchObject({ approverIsPaid: true, can: { submit: false, approve: true, discard: true } });

        // Three approvals at once by the same person: one stands, and the others say so.
        const all = await Promise.all([1, 2, 3].map(() => approveErpPayRun(shop.approver, runId, now)));
        expect(all.map((r) => [r.status, r.version])).toEqual(all.map(() => ['APPROVED', submitted.version + 1]));
        expect(all.filter((r) => !r.replayed)).toHaveLength(1);
        expect(await prisma.erpSalaryInstruction.count({ where: { runId } })).toBe(3);
        const [audit] = await prisma.auditLog.findMany({ where: { tenantId: shop.ws.tenantId, action: 'ERP_PAY_RUN_APPROVED' } });
        expect(audit.detailsJson).toMatchObject({ approverIsPaid: true });
        expect(await getErpPayRun(shop.preparer, runId)).toMatchObject({ approverIsPaid: true, decidedByName: 'HR approver', can: { post: true, discard: false } });
        expect(await reasonOf(discardErpPayRun(shop.preparer, runId, { expectedVersion: view.version + 1, discardCode: 'SOURCE_CHANGED' }))).toBe('ERP_PAYROLL_RUN_STEP');
    });

    it('posts once, and what is owed ties to the journal account by account', async () => {
        const posted = await Promise.all([1, 2, 3].map(() => postErpPayRun(shop.preparer, runId)));
        journalId = posted[0].journalId as string;
        expect(new Set(posted.map((p) => p.journalId)).size).toBe(1);
        expect(posted.every((p) => p.posted)).toBe(true);
        expect(await postErpPayRun(shop.approver, runId)).toMatchObject({ journalId, posted: true, replayed: true });
        expect(await prisma.erpJournal.count({ where: { tenantId: shop.ws.tenantId } })).toBe(1);

        const lines = await prisma.erpJournalLine.findMany({ where: { journalId }, select: { debitMinor: true, creditMinor: true, account: { select: { code: true } } } });
        const net = (code: string) => lines.filter((l) => l.account.code === code).reduce((sum, l) => sum + Number(l.creditMinor) - Number(l.debitMinor), 0);
        const owed = await prisma.erpPayrollObligation.findMany({ where: { runId } });
        expect(owed.length).toBeGreaterThan(0);
        for (const o of owed) expect([o.liability, net(PAYROLL_CODES[o.liability])]).toEqual([o.liability, o.amountMinor]);
        const codes = (Object.keys(PAYROLL_CODES) as PayrollPostingRole[]).filter((r) => !r.endsWith('EXPENSE')).map((r) => PAYROLL_CODES[r]);
        expect(codes.reduce((sum, code) => sum + net(code), 0)).toBe(owed.reduce((sum, o) => sum + o.amountMinor, 0));
        expect(net(PAYROLL_CODES.WAGES_EXPENSE)).toBe(0 - 3 * JULY_SLIP.cashGrossMinor);
        expect(net(PAYROLL_CODES.NET_PAY)).toBe(3 * JULY_SLIP.netPayMinor);
        expect(await getErpPayRun(shop.preparer, runId)).toMatchObject({ posted: true, journalId, can: { post: false, correct: true } });
    });

    it('reproduces from what was frozen, line by line', async () => {
        const again = await verifyErpPayRun(shop.approver, runId);
        expect(again).toMatchObject({ outcome: 'REPRODUCED', rulesSame: true, totalsSame: true });
        expect(again.payslips).toHaveLength(3);
        expect(again.payslips.every((p) => p.same && p.linesCompared > 5 && p.differences.length === 0)).toBe(true);
    });

    it('shows a payslip to a specialist and to the person it pays, and to nobody else', async () => {
        const [first, second] = await Promise.all(people.slice(0, 2).map((p) => prisma.erpPayslip.findFirstOrThrow({ where: { runId, employmentId: p.id } })));
        const reads = () => prisma.auditLog.count({ where: { tenantId: shop.ws.tenantId, action: 'ERP_PAY_READ', entity: 'ErpPayslip' } });
        const before = await reads();
        const special = await getErpPayslip(shop.preparer, first.id);
        expect(special).toMatchObject({ name: 'Synthetic First', runStatus: 'APPROVED', netChangeMinor: JULY_SLIP.netPayMinor, lastMonth: { periodCode: '2026-06', previous: null } });
        expect(special.lines.every((l) => l.rule !== '')).toBe(true);
        expect(special.input).not.toBeNull();

        const selfId = (await prisma.erpEmployment.findUniqueOrThrow({ where: { id: people[0].id } })).accountUserId as string;
        const self = await shop.ws.ctxOf(selfId);
        expect(await listMyPayslips(self)).toEqual([{ id: first.id, periodCode: JULY, runKind: 'REGULAR', paymentOn: '2026-07-31' }]);
        const mine = await getMyPayslip(self, first.id);
        expect(mine.totals).toMatchObject(JULY_SLIP);
        expect(mine).not.toHaveProperty('input');
        expect(await reads()).toBe(before + 2);

        expect(await reasonOf(getMyPayslip(self, second.id))).toBe('ERP_PAYSLIP_NOT_FOUND');
        expect(await reasonOf(getErpPayslip(self, first.id))).toBe('ERP_HR_VIEW_REQUIRED');
        // An administrator and a manager without the payroll key read none, whoever they are.
        expect(await reasonOf(getErpPayslip(shop.hr, first.id))).toBe('ERP_PAYROLL_VIEW_REQUIRED');
        expect(await reasonOf(getErpPayRun(shop.hr, runId))).toBe('ERP_PAYROLL_VIEW_REQUIRED');
        expect(await reasonOf(listMyPayslips(shop.hr))).toBe('ERP_HR_NO_LINKED_EMPLOYMENT');
        expect(await reasonOf(getMyPayslip({ ...self, apiKeyId: 'key' }, first.id))).toBe('ERP_PERSON_REQUIRED');
    });

    it('gives the treasury phase one instruction each, to somebody holding both keys', async () => {
        expect(await reasonOf(readSalaryInstructionsForPayment(withoutBank(shop.preparer), { runId }))).toBe('ERP_BANK_VIEW_REQUIRED');
        const { instructions, ...rest } = await readSalaryInstructionsForPayment(withBank(shop.preparer), { runId });
        expect(rest).toMatchObject({ contract: 'erp-salary-instructions/1', periodCode: JULY, missingBankDetails: [], notInstructed: [], recoveries: [] });
        expect(instructions.map((i) => [i.instructionKey, i.amount])).toEqual(
            people.map((p) => [`payroll:${runId}:${p.id}:1`, '1435.56']).sort(([a], [b]) => (a < b ? -1 : 1)));
        // Nothing left to complete, however often it is asked.
        expect(await completeErpSalaryInstructions(shop.approver, runId)).toEqual({ id: runId, written: false });
    });

    it('gives declarations their source and the books their totals', async () => {
        const source = await readPayRunDeclarationSource(shop.preparer, runId);
        expect(source).toMatchObject({ runId, periodCode: JULY });
        const books = await shop.ws.ctxOf(await shop.ws.addMember('books', Role.ADMIN));
        const totals = await readApprovedPayrollTotals(books, { bookId: shop.ws.bookId, periodCode: JULY });
        expect(totals.runs).toHaveLength(1);
        expect(totals.runs[0].withheld).toBeNull();
        expect(totals.runs[0].liabilities).toContainEqual({ liability: 'NET_PAY', amountMinor: 3 * JULY_SLIP.netPayMinor, dueOn: '2026-07-31' });
        mockBrakes.declarations = false;
        expect(await reasonOf(readPayRunDeclarationSource(shop.preparer, runId))).toBe('ERP_PAYROLL_DECLARATIONS_PAUSED');
    });

    it('compares the next month with this one, under its own rules', async () => {
        await shop.work(people, AUGUST);
        await shop.approveMonth(AUGUST);
        const august = await shop.prepare(AUGUST);
        expect(await getErpPayRun(shop.preparer, august.id)).toMatchObject({ rulesetCode: 'BG-2026-08', runNumber: 2 });
        const change = await compareErpPayRunWithLastMonth(shop.preparer, august.id);
        expect(change).toMatchObject({ periodCode: AUGUST, previousPeriodCode: JULY, previous: { netPayMinor: 3 * JULY_SLIP.netPayMinor } });
        expect(change.people.map((p) => p.name)).toEqual(people.map((p) => p.name));
        expect((await listErpPayRuns(shop.preparer, { bookId: shop.ws.bookId })).items.map((r) => r.id)).toEqual([august.id, runId]);
        const page = await listErpPayRuns(shop.preparer, { bookId: shop.ws.bookId, pageSize: 1 });
        expect(page.items).toHaveLength(1);
        expect((await listErpPayRuns(shop.preparer, { bookId: shop.ws.bookId, pageSize: 1, cursor: page.nextCursor as string })).items.map((r) => r.id)).toEqual([runId]);
    });

    it('keeps pay encrypted, and out of the trail, the journal and the outbox', async () => {
        const [slip] = await prisma.$queryRaw<Array<{ payslipFigures: string; frozenInput: string }>>`
            SELECT "payslipFigures", "frozenInput" FROM "ErpPayslip" WHERE "runId" = ${runId} LIMIT 1`;
        const [paid] = await prisma.$queryRaw<Array<Record<string, string>>>`
            SELECT "instructionAmount", "instructionIban", "instructionPayee" FROM "ErpSalaryInstruction" WHERE "runId" = ${runId} LIMIT 1`;
        const cells = [...Object.values(slip), ...Object.values(paid)];
        expect(cells.length).toBeGreaterThan(0);
        expect(cells.filter((cell) => !/^v[12]:/.test(String(cell)))).toEqual([]);

        const { tenantId } = shop.ws;
        const written = JSON.stringify([
            await prisma.auditLog.findMany({ where: { tenantId } }),
            await prisma.moduleOutboxEvent.findMany({ where: { tenantId } }),
            await prisma.erpJournal.findMany({ where: { tenantId }, select: { memo: true, lines: { select: { memo: true } } } }),
        ]);
        for (const p of people) expect(written).not.toContain(p.name);
        for (const word of ['peopleCount', 'isolatedCount', 'acknowledge', 'totalsJson', 'BG80BNBG', 'cashGrossMinor']) {
            expect([word, written.includes(word)]).toEqual([word, false]);
        }
        // Each amount of the payslip, of the run and of its journal, as cents and as text.
        const totals = await prisma.erpJournalLine.findMany({ where: { tenantId }, select: { debitMinor: true, creditMinor: true } });
        const amounts = [185_000, 143_556, 555_000, 430_668, ...totals.flatMap((l) => [Number(l.debitMinor), Number(l.creditMinor)])].filter((n) => n > 0);
        expect(amounts.length).toBeGreaterThan(8);
        expect(amountsIn(written, amounts)).toEqual([]);
    });

    it('refuses who may not act, by name, and another workspace altogether', async () => {
        const { bookId } = shop.ws;
        const ask = { bookId, periodCode: '2026-09', paymentOn: '2026-09-30', withholdingOn: '2026-09-30' };
        const act = (ctx: RequestContext) => reasonOf(prepareErpPayRun(ctx, { ...ask, commandId: randomUUID() }));
        expect(await act(shop.hr)).toBe('ERP_PAYROLL_VIEW_REQUIRED');
        expect(await act({ ...shop.preparer, apiKeyId: 'key' })).toBe('ERP_PERSON_REQUIRED');
        expect(await act({ ...shop.preparer, agentId: 'agent' })).toBe('ERP_PERSON_REQUIRED');
        expect(await act(shop.preparer)).toBe('ERP_HR_MONTH_NOT_APPROVED');
        const { shop: elsewhere } = await shopWith('pay-elsewhere', 0);
        expect(await reasonOf(getErpPayRun(elsewhere.preparer, runId))).toBe('ERP_HR_NOT_FOUND');
        expect(await reasonOf(postErpPayRun(elsewhere.preparer, runId))).toBe('ERP_HR_NOT_FOUND');
        expect(await reasonOf(listErpPayRuns(elsewhere.preparer, { bookId }))).not.toBe('accepted');
    });
});

describe('the same act twice', () => {
    it('prepares one run for a month, however many ask at once', async () => {
        const { shop } = await readyShop('pay-twice');
        const commandId = randomUUID();
        const runs = await Promise.allSettled([shop.prepare(JULY, commandId), shop.prepare(JULY, commandId), shop.prepare(JULY), shop.prepare(JULY)]);
        const made = runs.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
        expect(made.filter((r) => !r.replayed)).toHaveLength(1);
        expect(new Set(made.map((r) => r.id)).size).toBe(1);
        for (const r of runs) if (r.status === 'rejected') expect(await reasonOf(Promise.reject(r.reason))).toBe('ERP_PAYROLL_RUN_EXISTS');
        expect(await prisma.erpPayRun.count({ where: { tenantId: shop.ws.tenantId } })).toBe(1);
    });

    it('gives the same figures for the same inputs, and refuses a command id used for something else', async () => {
        const { shop } = await readyShop('pay-same');
        const commandId = randomUUID();
        const first = await shop.prepare(JULY, commandId);
        expect(await shop.prepare(JULY, commandId)).toEqual({ ...first, replayed: true });
        expect(await reasonOf(shop.prepare(AUGUST, commandId))).toBe('ERP_COMMAND_REUSED');
        expect(await reasonOf(discardErpPayRun(shop.preparer, first.id, { expectedVersion: 1, discardCode: 'OTHER' }))).toBe('ERP_FIELD_INVALID');
        await discardErpPayRun(shop.preparer, first.id, { expectedVersion: 1, discardCode: 'OTHER', note: 'Synthetic reason' });
        const second = await shop.prepare(JULY);
        const [a, b] = await Promise.all([runRow(first.id), runRow(second.id)]);
        expect(b.runNumber).toBe(a.runNumber + 1);
        expect([b.inputsHash, b.resultsHash, b.totalsJson]).toEqual([a.inputsHash, a.resultsHash, a.totalsJson]);
        const hashes = (runId: string) => prisma.erpPayslip.findMany({ where: { runId }, orderBy: { employmentId: 'asc' }, select: { employmentId: true, inputHash: true, figuresHash: true } });
        expect(await hashes(second.id)).toEqual(await hashes(first.id));
        // A discarded run keeps its figures and stays discarded.
        expect(await verifyErpPayRun(shop.preparer, first.id)).toMatchObject({ outcome: 'REPRODUCED' });
        expect(await reasonOf(submitErpPayRun(shop.preparer, first.id, { expectedVersion: 2 }))).toBe('ERP_PAYROLL_RUN_STEP');
    });
});

describe('what an approval will not sign', () => {
    /** Past every trigger, as only the owner of the database could. */
    const tamper = (change: (db: Prisma.TransactionClient) => Promise<unknown>) =>
        prisma.$transaction(async (db) => {
            await db.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
            await change(db);
        });

    it('refuses figures that are not what the frozen inputs give', async () => {
        const { shop, people } = await readyShop('pay-tamper');
        const run = await shop.prepare(JULY);
        const submitted = await submitErpPayRun(shop.preparer, run.id, { expectedVersion: 1 });
        const ask = { expectedVersion: submitted.version, resultsHash: submitted.resultsHash };
        const { id: slipId } = await prisma.erpPayslip.findFirstOrThrow({ where: { runId: run.id, employmentId: people[0].id } });
        const [stored] = await prisma.$queryRaw<Array<{ payslipFigures: string }>>`SELECT "payslipFigures" FROM "ErpPayslip" WHERE "id" = ${slipId}`;
        // The product's own role may not touch a payslip at all.
        await expect(prisma.$transaction(async (db) => {
            await db.$executeRawUnsafe('SET LOCAL ROLE app_user');
            await db.$executeRaw`UPDATE "ErpPayslip" SET "payslipFigures" = 'v1:x' WHERE "id" = ${slipId}`;
        })).rejects.toThrow('permission denied');
        await expect(prisma.$executeRaw`UPDATE "ErpPayslip" SET "figuresHash" = 'x' WHERE "id" = ${slipId}`).rejects.toThrow();

        const figures = await readFigures(slipId, shop);
        const altered = { ...figures, totals: { ...figures.totals, netPayMinor: figures.totals.netPayMinor + 100 } };
        await tamper((db) => db.$executeRaw`UPDATE "ErpPayslip" SET "payslipFigures" = ${encryptField(JSON.stringify(altered))} WHERE "id" = ${slipId}`);
        expect(await reasonOf(approveErpPayRun(shop.approver, run.id, ask))).toBe('ERP_PAYROLL_RESULTS_CHANGED');
        expect(await verifyErpPayRun(shop.preparer, run.id)).toMatchObject({ outcome: 'DIFFERENT' });
        await tamper((db) => db.$executeRaw`UPDATE "ErpPayslip" SET "payslipFigures" = ${stored.payslipFigures} WHERE "id" = ${slipId}`);

        // The run's own totals, and the rules it froze.
        const row = await runRow(run.id);
        const raised = JSON.stringify(row.totalsJson).replace(/"netPayMinor":(\d+)/, (_, n: string) => `"netPayMinor":${Number(n) + 1}`);
        await tamper((db) => db.$executeRaw`UPDATE "ErpPayRun" SET "totalsJson" = ${raised}::jsonb WHERE "id" = ${run.id}`);
        expect(await reasonOf(approveErpPayRun(shop.approver, run.id, ask))).toBe('ERP_PAYROLL_RESULTS_CHANGED');
        await tamper((db) => db.$executeRaw`UPDATE "ErpPayRun" SET "totalsJson" = ${JSON.stringify(row.totalsJson)}::jsonb WHERE "id" = ${run.id}`);
        await expect(approveErpPayRun(shop.approver, run.id, ask)).resolves.toMatchObject({ status: 'APPROVED' });
    });

    async function readFigures(slipId: string, shop: PayrollShop): Promise<PayslipFigures> {
        const row = await runInTenantReadContext(shop.preparer, (db) => db.erpPayslip.findFirstOrThrow({ where: { id: slipId }, select: { payslipFigures: true } }));
        return JSON.parse(row.payslipFigures as string) as PayslipFigures;
    }

    it('refuses a run whose approved time moved, until it is prepared again', async () => {
        const { shop } = await readyShop('pay-moved');
        const run = await shop.prepare(JULY);
        await reopenTimeMonth(shop.approver, JULY, { bookId: shop.ws.bookId, expectedVersion: 1, reopenCause: 'PAYROLL_QUERY' });
        expect(await reasonOf(shop.decide(run))).toBe('ERP_PAYROLL_SOURCE_CHANGED');
        expect(await getErpPayRun(shop.approver, run.id)).toMatchObject({ timeCurrent: false, can: { approve: false, discard: true } });
        await discardErpPayRun(shop.approver, run.id, { expectedVersion: 2, discardCode: 'SOURCE_CHANGED' });
        expect(await reasonOf(shop.prepare(JULY))).toBe('ERP_HR_MONTH_NOT_APPROVED');
        await shop.approveMonth(JULY);
        await expect(shop.decide(await shop.prepare(JULY))).resolves.toMatchObject({ status: 'APPROVED' });
    });
});

describe('people payroll cannot pay yet', () => {
    it('leaves somebody to a specialist, asks to be told so, and pays them by a correction', async () => {
        const { shop, people } = await shopWith('pay-isolated', 3);
        const left = await shop.person('Synthetic Unsorted', { terms: false });
        await shop.work([...people, left], JULY);
        await shop.approveMonth(JULY);
        const run = await shop.prepare(JULY);
        const view = await getErpPayRun(shop.approver, run.id);
        expect(view).toMatchObject({ peopleCount: 4, isolatedCount: 1, needs: { acknowledgeIsolated: true, acknowledgeSmallGroup: false } });
        const isolated = view.people.find((p) => p.employmentId === left.id);
        expect(isolated?.isolation).not.toBeNull();
        expect(isolated?.totals).toBeNull();

        const submitted = await submitErpPayRun(shop.preparer, run.id, { expectedVersion: 1 });
        const ask = { expectedVersion: submitted.version, resultsHash: submitted.resultsHash };
        expect(await reasonOf(approveErpPayRun(shop.approver, run.id, ask))).toBe('ERP_PAYROLL_ISOLATED_NOT_ACKNOWLEDGED');
        await approveErpPayRun(shop.approver, run.id, { ...ask, acknowledgeIsolated: true });
        await postErpPayRun(shop.preparer, run.id);
        expect(await prisma.erpSalaryInstruction.count({ where: { runId: run.id } })).toBe(3);

        const correct = () => prepareErpPayRunCorrection(shop.preparer, {
            bookId: shop.ws.bookId, periodCode: JULY, paymentOn: '2026-08-14', withholdingOn: '2026-08-14', commandId: randomUUID(),
        });
        // Still nothing payroll can work out.
        expect(['ERP_PAYROLL_NOTHING_TO_CORRECT', 'ERP_PAYROLL_CORRECTION_NEEDS_SPECIALIST']).toContain(await reasonOf(correct()));
        await shop.terms(left.id);
        const delta = await correct();
        const change = await getErpPayRun(shop.approver, delta.id);
        expect(change.people.map((p) => [p.employmentId, p.totals])).toEqual([[left.id, expect.objectContaining(JULY_SLIP)]]);
        expect(change).toMatchObject({ runKind: 'DELTA', sequence: 1, originalRunId: run.id, needs: { acknowledgeSmallGroup: true } });
        const submittedDelta = await submitErpPayRun(shop.preparer, delta.id, { expectedVersion: 1 });
        const askDelta = { expectedVersion: submittedDelta.version, resultsHash: submittedDelta.resultsHash };
        expect(await reasonOf(approveErpPayRun(shop.approver, delta.id, askDelta))).toBe('ERP_PAYROLL_SMALL_GROUP_NOT_ACKNOWLEDGED');
        await approveErpPayRun(shop.approver, delta.id, { ...askDelta, acknowledgeSmallGroup: true });
        await postErpPayRun(shop.preparer, delta.id);
        const totals = await readApprovedPayrollTotals(shop.preparer, { bookId: shop.ws.bookId, periodCode: JULY });
        expect(totals.runs.map((r) => [r.runKind, r.withheld, r.liabilities === null])).toEqual([['REGULAR', null, false], ['DELTA', 'TOO_FEW_PEOPLE', true]]);
    });

    it('names whoever has no bank account, and instructs them once one is recorded', async () => {
        const { shop } = await shopWith('pay-iban', 2);
        const without = await shop.person('Synthetic Cashless', { iban: null });
        const people = await prisma.erpEmployment.findMany({ where: { tenantId: shop.ws.tenantId }, select: { id: true, employeeId: true } });
        await shop.work(people.map((p) => ({ ...p, name: '' })), JULY);
        await shop.approveMonth(JULY);
        const run = await shop.decide(await shop.prepare(JULY));
        const treasury = withBank(shop.preparer);
        expect((await getErpPayRun(shop.preparer, run.id)).missingBankDetails).toEqual([without.id]);
        const first = await readSalaryInstructionsForPayment(treasury, { runId: run.id });
        expect(first.instructions).toHaveLength(2);
        expect(first).toMatchObject({ missingBankDetails: [without.id], notInstructed: [] });
        expect(await completeErpSalaryInstructions(shop.approver, run.id)).toMatchObject({ written: false });

        await shop.bank(without, 'BG18RZBB91550123456789');
        expect(await readSalaryInstructionsForPayment(treasury, { runId: run.id })).toMatchObject({ missingBankDetails: [], notInstructed: [without.id] });
        const done = await Promise.all([1, 2, 3].map(() => completeErpSalaryInstructions(shop.approver, run.id)));
        expect(done.filter((d) => d.written)).toHaveLength(1);
        const all = await readSalaryInstructionsForPayment(treasury, { runId: run.id });
        expect(new Set(all.instructions.map((i) => i.employmentId)).size).toBe(3);
        expect(all.instructions).toHaveLength(3);
        // The run itself did not move.
        expect((await runRow(run.id)).version).toBe(run.version);
    });
});

describe('the brakes', () => {
    it('stop preparing and paying, and never reading, verifying or posting what was approved', async () => {
        const { shop } = await readyShop('pay-brakes');
        mockBrakes.prepare = false;
        expect(await reasonOf(shop.prepare(JULY))).toBe('ERP_PAYROLL_PREPARE_PAUSED');
        expect((await listErpPayRuns(shop.preparer, { bookId: shop.ws.bookId })).can.prepare).toBe(false);
        mockBrakes.prepare = true;
        const prepared = await shop.prepare(JULY);
        mockBrakes.payout = false;
        const run = await shop.decide(prepared);
        expect(await prisma.erpSalaryInstruction.count({ where: { runId: run.id } })).toBe(0);
        expect(await reasonOf(readSalaryInstructionsForPayment(withBank(shop.preparer), { runId: run.id }))).toBe('ERP_PAYROLL_PAYOUT_PAUSED');
        expect(await reasonOf(completeErpSalaryInstructions(shop.approver, run.id))).toBe('ERP_PAYROLL_PAYOUT_PAUSED');
        mockBrakes.prepare = false;
        expect(await postErpPayRun(shop.preparer, run.id)).toMatchObject({ posted: true });
        expect(await verifyErpPayRun(shop.preparer, run.id)).toMatchObject({ outcome: 'REPRODUCED' });
        expect(await getErpPayRun(shop.preparer, run.id)).toMatchObject({ posted: true, can: { correct: false } });
        mockBrakes.payout = true;
        expect(await completeErpSalaryInstructions(shop.approver, run.id)).toMatchObject({ written: true });
        expect(await prisma.erpSalaryInstruction.count({ where: { runId: run.id } })).toBe(3);
    });
});

it('works weekdays only, in both months', () => {
    expect([weekDays(JULY).length, weekDays(AUGUST).length]).toEqual([23, 21]);
});
