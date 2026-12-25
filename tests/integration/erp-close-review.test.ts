/**
 * What an outside review of the controlled close looked for (Inflect Business
 * P18.2): figures a hand reversal bends, documents a close walks past,
 * reversals made twice, and the ways round the two people a lock needs.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { closeCommand, closeLine, closeWorld, lockPeriodForTest, type CloseCompany } from '../helpers/erp-close';
import { taxWorld, type TaxBook } from '../helpers/erp-tax-fixture';
import { closeErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { postErpJournal, reverseErpJournal } from '@/app-layer/usecases/erp/journals';
import { decideErpCloseAdjustment, postDueErpCloseReversals, proposeErpCloseAdjustment } from '@/app-layer/usecases/erp/close/adjustments';
import type { AdjustmentInput } from '@/app-layer/usecases/erp/close/adjustment-content';
import { freezeErpCloseRun, getErpCloseSnapshot, lockErpCloseRun } from '@/app-layer/usecases/erp/close/lock';
import { decideErpPeriodReopening, requestErpPeriodReopening } from '@/app-layer/usecases/erp/close/reopenings';
import { getErpCloseRun, signErpCloseItem, startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';
import { readForeignBalancesInTx } from '@/app-layer/usecases/erp/close/foreign-balances';
import type { CloseScope } from '@/app-layer/usecases/erp/close/scope';
import { createErpCustomer } from '@/app-layer/usecases/erp/master-records';
import { runInTenantContext } from '@/lib/db-context';
import { postErpSupplierBill } from '@/app-layer/usecases/erp/document-posting';

/** Runs once, between the read of what is due and the first posting that follows it. */
let beforePosting: (() => Promise<unknown>) | null = null;
jest.mock('@/app-layer/usecases/erp/journals', () => {
    const actual = jest.requireActual('@/app-layer/usecases/erp/journals');
    return {
        ...actual,
        postErpSourceEvent: async (...args: unknown[]) => {
            const first = beforePosting;
            beforePosting = null;
            if (first) await first();
            return actual.postErpSourceEvent(...args);
        },
    };
});

jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});

const PURCHASES = { payableAccount: '401', vatAccount: '4531' };
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpclrev', { explicitT1: true });
const cw = closeWorld(prisma, w);
const tax = taxWorld(prisma, w);

const sale = (amount: string) => [closeLine('501', 'DEBIT', amount), closeLine('702', 'CREDIT', amount)];
const start = async (c: CloseCompany, periodCode: string, assigneeUserId?: string) =>
    (await startErpCloseRun(c.owner, { bookId: c.bookId, periodCode, commandId: closeCommand(), ...(assigneeUserId ? { assigneeUserId } : {}) })).id;
const propose = (c: CloseCompany, runId: string, input: AdjustmentInput) =>
    proposeErpCloseAdjustment(c.owner, c.bookId, runId, { ...input, evidenceReference: 'NOTE-1', commandId: closeCommand() });
const approve = (c: CloseCompany, id: string, expectedVersion = 1) => decideErpCloseAdjustment(c.controller, c.bookId, id, { decision: 'APPROVE', expectedVersion });
const itemOf = async (c: CloseCompany, runId: string, code: string) => (await getErpCloseRun(c.owner, c.bookId, runId)).items.find((i) => i.itemCode === code)!;
const blockersOf = async (c: CloseCompany, runId: string, code: string) =>
    ((await itemOf(c, runId, code)).reading as { blockers: Array<{ code: string }> } | null)?.blockers.map((b) => b.code);
const undoByHand = async (c: CloseCompany, journalId: string, entryDate: string) => {
    const draft = await reverseErpJournal(c.owner, journalId, { commandId: closeCommand(), entryDate });
    return postErpJournal(c.controller, draft.id, { expectedVersion: 1 });
};
const refused = (p: Promise<unknown>) => p.then(() => 'accepted', (e: Error) => e.message.match(/ERP_[A-Z_]+/g)?.pop() ?? e.message.slice(-200));
async function balance(c: CloseCompany, code: string): Promise<number> {
    const sum = await prisma.erpJournalLine.aggregate({ where: { bookId: c.bookId, account: { code }, journal: { status: 'POSTED' } }, _sum: { debitMinor: true, creditMinor: true } });
    return Number(sum._sum.debitMinor ?? 0) - Number(sum._sum.creditMinor ?? 0);
}

beforeAll(async () => w.setUp());
afterAll(async () => {
    await cw.tearDown(tax.tables());
    await prisma.$disconnect();
});

describe('the result a year is taxed on', () => {
    const resultOf = async (c: CloseCompany, runId: string) => {
        const run = await getErpCloseRun(c.owner, c.bookId, runId);
        const frozen = await freezeErpCloseRun(c.owner, c.bookId, runId, { expectedVersion: run.version });
        const snapshot = await getErpCloseSnapshot(c.owner, c.bookId, runId, frozen.snapshotNo as number);
        return snapshot.frozen.resultBeforeTaxMinor;
    };

    it('stays the same when the tax and the transfer are taken back by hand', async () => {
        const c = await cw.company(['2026-12']);
        await c.post('2026-12-05', sale('1000.00'));
        const runId = await start(c, '2026-12');
        expect(await resultOf(c, runId)).toBe('100000');
        const charge = await approve(c, (await propose(c, runId, { adjustmentKind: 'CORPORATE_TAX', lines: [closeLine('624', 'DEBIT', '100.00'), closeLine('498', 'CREDIT', '100.00')] })).id);
        const transfer = await approve(c, (await propose(c, runId, { adjustmentKind: 'CLOSING_TRANSFER', resultAccountCode: '123' })).id);
        expect(await resultOf(c, runId)).toBe('100000');
        await undoByHand(c, transfer.journalId as string, '2026-12-31');
        expect(await resultOf(c, runId)).toBe('100000');
        await undoByHand(c, charge.journalId as string, '2026-12-31');
        expect(await resultOf(c, runId)).toBe('100000');
    });
});

describe('a reversal due at the start of a month', () => {
    it('is not made twice when a person makes it first', async () => {
        const c = await cw.company(['2026-01', '2026-02']);
        await c.post('2026-01-10', sale('500.00'));
        const runId = await start(c, '2026-01');
        const accrual = await approve(c, (await propose(c, runId, { adjustmentKind: 'ACCRUAL', reversesOn: '2026-02-01', lines: [closeLine('602', 'DEBIT', '90.00'), closeLine('498', 'CREDIT', '90.00')] })).id);
        beforePosting = () => undoByHand(c, accrual.journalId as string, '2026-02-01');
        await postDueErpCloseReversals(c.owner, c.bookId, { periodCode: '2026-02' }).catch(() => undefined);
        expect(beforePosting).toBeNull();
        expect(await balance(c, '602')).toBe(0);
        // Asked again, the entry names the reversal the person made.
        await postDueErpCloseReversals(c.owner, c.bookId, { periodCode: '2026-02' });
        const row = await prisma.erpCloseAdjustment.findUniqueOrThrow({ where: { id: accrual.id } });
        expect((await prisma.erpJournal.findUniqueOrThrow({ where: { id: row.reversalJournalId as string } })).reversesJournalId).toBe(accrual.journalId);
        expect(await balance(c, '602')).toBe(0);
    });

    it('waits for the reversal a person has drafted', async () => {
        const c = await cw.company(['2026-01', '2026-02']);
        await c.post('2026-01-10', sale('500.00'));
        const accrual = await approve(c, (await propose(c, await start(c, '2026-01'), { adjustmentKind: 'ACCRUAL', reversesOn: '2026-02-01', lines: [closeLine('602', 'DEBIT', '90.00'), closeLine('498', 'CREDIT', '90.00')] })).id);
        const draft = await reverseErpJournal(c.owner, accrual.journalId as string, { commandId: closeCommand(), entryDate: '2026-02-01' });
        expect(await postDueErpCloseReversals(c.owner, c.bookId, { periodCode: '2026-02' })).toMatchObject({ reversed: [], awaiting: [{ journalId: draft.id, journalStatus: 'DRAFT' }], remaining: 1 });
        await postErpJournal(c.controller, draft.id, { expectedVersion: 1 });
        expect(await postDueErpCloseReversals(c.owner, c.bookId, { periodCode: '2026-02' })).toMatchObject({ reversed: [{ journalId: draft.id }], remaining: 0 });
        expect(await balance(c, '602')).toBe(0);
    });
});

describe('an entry posted by a call that never finished', () => {
    it('is finished by approving again, without a second journal', async () => {
        const c = await cw.company(['2026-12']);
        await c.post('2026-12-05', sale('1000.00'));
        const runId = await start(c, '2026-12');
        const transfer = await propose(c, runId, { adjustmentKind: 'CLOSING_TRANSFER', resultAccountCode: '123' });
        const done = await approve(c, transfer.id);
        await prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
            await tx.erpCloseAdjustment.update({ where: { id: transfer.id }, data: { adjustmentStatus: 'PROPOSED', journalId: null, decidedByUserId: null, decidedAt: null, version: 1 } });
        });
        expect(await approve(c, transfer.id)).toMatchObject({ adjustmentStatus: 'POSTED', journalId: done.journalId });
        expect(await balance(c, '123')).toBe(-100_000);
    });
});

describe('documents of a month', () => {
    let book: TaxBook;
    let c: CloseCompany;
    let supplierId = '';
    beforeAll(async () => {
        book = await tax.openTaxBook('CLR', '204000226', ['2026-06', '2026-07'], { reviewed: false });
        c = await cw.companyOf(book.bookId);
        supplierId = await tax.supplier('Seller OOD', 'BG', 'BG203000112');
    });

    it('hold a month without postings to its close', async () => {
        const june = await c.period('2026-06');
        const close = () => reasonOf(closeErpFiscalPeriod(c.controller, june.id, { expectedVersion: 1 }));
        const bill = await tax.bill(book, supplierId, 'B-601', '2026-06-15', 10_000, 2000, { post: false });
        expect(await close()).toBe('ERP_PERIOD_NEEDS_CLOSE_RUN');
        expect(await refused(prisma.erpFiscalPeriod.update({ where: { id: june.id }, data: { status: 'CLOSED', version: 2, closedAt: new Date(), closedByUserId: w.user.owner } }))).toBe('ERP_PERIOD_NEEDS_CLOSE_RUN');
        expect(await blockersOf(c, await start(c, '2026-06'), 'UNPOSTED')).toEqual(['BILL_NOT_POSTED']);
        await postErpSupplierBill(c.clerk, bill.id, { ...PURCHASES, expectedVersion: bill.version });
    });

    it('that arrive after it was closed hold the next one', async () => {
        await lockPeriodForTest(prisma, (await c.period('2026-06')).id, w.user.owner);
        const july = await start(c, '2026-07');
        expect(await blockersOf(c, july, 'UNPOSTED')).toEqual([]);
        const late = await tax.bill(book, supplierId, 'B-602', '2026-06-20', 5_000, 2000, { post: false });
        expect(await reasonOf(postErpSupplierBill(c.clerk, late.id, { ...PURCHASES, expectedVersion: late.version }))).toBe('ERP_PERIOD_CLOSED');
        expect(await blockersOf(c, july, 'UNPOSTED')).toEqual(['BILL_NOT_POSTED']);
        // A day before the book's first month never posts, so it holds nothing.
        await tax.bill(book, supplierId, 'B-501', '2026-05-20', 5_000, 2000, { post: false });
        expect((await itemOf(c, july, 'UNPOSTED')).reading).toMatchObject({ blockers: [{ code: 'BILL_NOT_POSTED', ref: 'B-602', count: 1 }] });
    });
});

it('a draft journal holds a month without postings to its close', async () => {
    const c = await cw.company(['2026-01', '2026-02']);
    const journalId = await c.post('2026-02-10', sale('10.00'));
    await reverseErpJournal(c.owner, journalId, { commandId: closeCommand(), entryDate: '2026-02-11' });
    await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.erpJournal.updateMany({ where: { bookId: c.bookId, status: 'DRAFT' }, data: { entryDate: new Date('2026-01-31'), periodId: (await c.period('2026-01')).id } });
    });
    expect(await reasonOf(closeErpFiscalPeriod(c.controller, (await c.period('2026-01')).id, { expectedVersion: 1 }))).toBe('ERP_PERIOD_NEEDS_CLOSE_RUN');
});

it('refuses an entry past what a close reads, so none waits unseen', async () => {
    const c = await cw.company(['2026-01']);
    await c.post('2026-01-10', sale('500.00'));
    const runId = await start(c, '2026-01');
    const entry: AdjustmentInput = { adjustmentKind: 'OTHER', lines: [closeLine('602', 'DEBIT', '1.00'), closeLine('498', 'CREDIT', '1.00')] };
    const first = await propose(c, runId, entry);
    const { id: _id, contentJson, ...row } = await prisma.erpCloseAdjustment.findUniqueOrThrow({ where: { id: first.id } });
    await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.erpCloseAdjustment.createMany({
            data: Array.from({ length: 498 }, (_, i) => ({ ...row, contentJson: contentJson as object, adjustmentNo: i + 2, commandId: `filler-${i}`, adjustmentStatus: 'POSTED', journalId: 'filler', decidedByUserId: w.user.controller, decidedAt: new Date() })),
        });
    });
    const last = await propose(c, runId, entry);
    expect((await itemOf(c, runId, 'ACCRUALS')).reading).toMatchObject({ blockers: [{ ref: '1', count: 2 }, { ref: String(last.adjustmentNo), count: 2 }] });
    expect(await reasonOf(propose(c, runId, entry))).toBe('ERP_CLOSE_TOO_LARGE');
});

it('remeasures what is open however many foreign items were settled before', async () => {
    const c = await cw.company(['2026-01']);
    const { id: customerId } = await createErpCustomer(c.clerk, { legalName: 'Synthetic Buyer Inc', countryCode: 'US' });
    const owed = await c.post('2026-01-10', [{ ...closeLine('411', 'DEBIT', '100.00'), currency: 'USD', rate: '0.9', customerId }, closeLine('702', 'CREDIT', '90.00')], 'RECEIVABLE');
    await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.$executeRaw`
            INSERT INTO "ErpJournal" SELECT (jsonb_populate_record(j, jsonb_build_object('id', j."id" || '-' || n, 'number', 100000 + n, 'commandKey', j."commandKey" || '-' || n))).*
              FROM "ErpJournal" j, generate_series(1, 5002) n WHERE j."id" = ${owed}`;
        await tx.$executeRaw`
            INSERT INTO "ErpJournalLine" SELECT (jsonb_populate_record(l, jsonb_build_object('id', l."id" || '-' || n, 'journalId', l."journalId" || '-' || n))).*
              FROM "ErpJournalLine" l, generate_series(1, 5002) n WHERE l."journalId" = ${owed} AND l."lineCurrency" = 'USD'`;
        await tx.$executeRaw`
            INSERT INTO "ErpOpenItem" SELECT (jsonb_populate_record(i, jsonb_build_object('id', i."id" || '-' || n, 'journalId', i."journalId" || '-' || n, 'lineId', i."lineId" || '-' || n, 'signedMinor', CASE WHEN n % 2 = 0 THEN 9000 ELSE -9000 END))).*
              FROM "ErpOpenItem" i, generate_series(1, 5002) n WHERE i."journalId" = ${owed}`;
        await tx.$executeRaw`
            INSERT INTO "ErpAllocation" ("id", "tenantId", "bookId", "debitItemId", "creditItemId", "accountId", "amountMinor", "currency", "allocationDay", "allocationSource", "commandId", "commandHash")
            SELECT i."id" || '-a' || n, i."tenantId", i."bookId", i."id" || '-' || (2 * n), i."id" || '-' || (2 * n - 1), i."accountId", 9000, 'EUR', '2026-01-20', 'MANUAL', i."id" || '-a' || n, repeat('0', 64)
              FROM "ErpOpenItem" i, generate_series(1, 2501) n WHERE i."journalId" = ${owed} AND i."id" NOT LIKE '%-%'`;
    });
    const ctx = { tenantId: w.T1, bookId: c.bookId, currency: 'EUR', endDay: '2026-01-31', endsOn: new Date('2026-01-31') } as CloseScope;
    // Rows joined one by one, as a database that has not counted these tables yet may choose: still inside the transaction's limit.
    const read = await runInTenantContext(c.owner, async (db) => {
        await db.$executeRaw`SET LOCAL enable_hashjoin = off`;
        await db.$executeRaw`SET LOCAL enable_mergejoin = off`;
        return readForeignBalancesInTx(db, ctx);
    }).catch((e) => e.details?.reason ?? e.message);
    expect(read).toEqual([{ balanceKind: 'RECEIVABLE', currency: 'USD', foreignMinor: '10000', carryingMinor: '9000' }]);
});

describe('the tasks of a close', () => {
    let c: CloseCompany;
    let runId = '';
    const taskOf = async (code: string) => prisma.task.findUniqueOrThrow({ where: { id: (await itemOf(c, runId, code)).task!.id } });
    beforeAll(async () => {
        c = await cw.company(['2026-01']);
        await c.post('2026-01-10', sale('500.00'));
        runId = await start(c, '2026-01', w.user.clerk);
    });

    it('sign nothing when a person completes them, and follow their line whoever left', async () => {
        const before = await taskOf('UNPOSTED');
        expect(before.assigneeUserId).toBe(w.user.clerk);
        await prisma.$transaction(async (tx) => {
            await tx.task.update({ where: { id: before.id }, data: { status: 'CANCELED', completedAt: new Date(), version: { increment: 1 } } });
        });
        expect(await itemOf(c, runId, 'UNPOSTED')).toMatchObject({ itemStatus: 'OPEN', signedByUserId: null });
        const membership = await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: w.T1, userId: w.user.clerk } });
        await prisma.tenantMembership.update({ where: { id: membership.id }, data: { status: 'DEACTIVATED' } });
        try {
            await signErpCloseItem(c.owner, c.bookId, runId, 'UNPOSTED', { expectedVersion: 1 });
            const journal = await c.post('2026-01-12', sale('20.00'));
            await reverseErpJournal(c.owner, journal, { commandId: closeCommand(), entryDate: '2026-01-12' });
            await freezeErpCloseRun(c.owner, c.bookId, runId, { expectedVersion: 1 });
            expect(await itemOf(c, runId, 'UNPOSTED')).toMatchObject({ itemStatus: 'STALE' });
            expect(await taskOf('UNPOSTED')).toMatchObject({ status: 'OPEN', completedAt: null });
        } finally {
            await prisma.tenantMembership.update({ where: { id: membership.id }, data: { status: 'ACTIVE' } });
        }
    });

    it('a stale line is never signed again by writing only its status', async () => {
        const line = await prisma.erpCloseItem.findFirstOrThrow({ where: { closeRunId: runId, itemCode: 'UNPOSTED' } });
        expect(await refused(prisma.erpCloseItem.update({ where: { id: line.id }, data: { itemStatus: 'SIGNED', version: line.version + 1 } }))).toBe('ERP_CLOSE_ITEM_SIGNATURE');
    });
});

describe('locking', () => {
    let c: CloseCompany;
    let runId = '';
    let version = 0;
    beforeAll(async () => {
        c = await cw.company(['2026-01', '2026-02', '2026-03']);
        await c.post('2026-01-10', sale('500.00'));
        await c.post('2026-02-10', sale('60.00'));
        runId = await start(c, '2026-01');
        await c.signAll(runId);
        version = (await freezeErpCloseRun(c.owner, c.bookId, runId, { expectedVersion: 1 })).version;
    });

    it('waits for the month before', async () => {
        expect(await reasonOf(startErpCloseRun(c.owner, { bookId: c.bookId, periodCode: '2026-02', commandId: closeCommand() }))).toBe('ERP_PERIOD_EARLIER_OPEN');
        expect(await reasonOf(closeErpFiscalPeriod(c.controller, (await c.period('2026-03')).id, { expectedVersion: 1 }))).toBe('ERP_PERIOD_EARLIER_OPEN');
    });

    it('is never a key, an agent or a job', async () => {
        for (const over of [{ apiKeyId: 'key-1' }, { agentId: 'agent-1' }]) {
            await expect(lockErpCloseRun({ ...c.controller, ...over }, c.bookId, runId, { expectedVersion: version })).rejects.toMatchObject({ status: 403 });
        }
        expect((await c.period('2026-01')).status).toBe('OPEN');
    });

    it('happens once however many ask at once, and answers the same again', async () => {
        const lock = () => lockErpCloseRun(c.controller, c.bookId, runId, { expectedVersion: version });
        const both = await Promise.all([lock(), lock()]);
        expect(both.map((r) => r.replayed).sort()).toEqual([false, true]);
        expect(await lock()).toMatchObject({ closeStatus: 'LOCKED', replayed: true });
        expect(await c.period('2026-01')).toMatchObject({ status: 'CLOSED', version: 2 });
        expect(await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'ERP_CLOSE_LOCKED', entityId: runId } })).toBe(1);
    });

    it('takes no posting after it, and opens again only by a second person', async () => {
        expect(await reasonOf(c.post('2026-01-20', sale('1.00')))).toBe('ERP_PERIOD_CLOSED');
        const asked = await requestErpPeriodReopening(c.controller, { bookId: c.bookId, periodCode: '2026-01', periodVersion: 2, requestCode: 'LATE_DOCUMENT', evidenceReference: 'MEMO-1', commandId: closeCommand() });
        expect(await reasonOf(decideErpPeriodReopening(c.controller, c.bookId, asked.id, { decision: 'APPROVE', expectedVersion: 1 }))).toBe('ERP_REOPENING_SELF_APPROVAL');
        const decide = () => decideErpPeriodReopening(c.owner, c.bookId, asked.id, { decision: 'APPROVE', expectedVersion: 1 });
        const answers = await Promise.all([decide(), decide()]);
        expect(answers.map((a) => a.reopeningStatus)).toEqual(['APPROVED', 'APPROVED']);
        expect(await c.period('2026-01')).toMatchObject({ status: 'OPEN', version: 3 });
        // The old lock stays readable and never answers for the month again.
        expect(await reasonOf(lockErpCloseRun(c.controller, c.bookId, runId, { expectedVersion: version }))).not.toBe('resolved');
        expect((await c.period('2026-01')).status).toBe('OPEN');
        await c.post('2026-01-20', sale('1.00'));
    });
});
