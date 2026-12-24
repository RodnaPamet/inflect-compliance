/**
 * What the month close refuses, and what asking twice does: outside balances,
 * closing entries and reopening requests against the real database. A refusal
 * leaves every row as it was; the same decision again answers the first one.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { closeCommand, closeLine, closeWorld, lockPeriodForTest, type CloseCompany } from '../helpers/erp-close';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { closeErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { discardErpJournal } from '@/app-layer/usecases/erp/journals';
import { decideErpCloseImport, importErpCloseBalances, listErpCloseImports, type CloseImportInput } from '@/app-layer/usecases/erp/close/imports';
import {
    decideErpCloseAdjustment, listErpCloseAdjustments, postDueErpCloseReversals, proposeErpCloseAdjustment, withdrawErpCloseAdjustment,
} from '@/app-layer/usecases/erp/close/adjustments';
import type { AdjustmentInput } from '@/app-layer/usecases/erp/close/adjustment-content';
import {
    decideErpPeriodReopening, listErpPeriodReopenings, requestErpPeriodReopening, withdrawErpPeriodReopening,
} from '@/app-layer/usecases/erp/close/reopenings';
import { startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpclref', { explicitT1: true });
const cw = closeWorld(prisma, w);

beforeAll(async () => w.setUp());
afterAll(async () => {
    await cw.tearDown();
    await prisma.$disconnect();
});

describe('outside balances of a month', () => {
    let c: CloseCompany;
    const input = (over: Partial<CloseImportInput> = {}): CloseImportInput => ({
        bookId: c.bookId, periodCode: '2026-01', sourceCode: 'BANK', asOfDay: '2026-01-31', balances: [{ accountCode: '503', balance: '100.00' }], pending: [],
        evidenceReference: 'STATEMENT-1', commandId: closeCommand(), ...over,
    });
    const rows = () => prisma.erpCloseImport.count({ where: { bookId: c.bookId } });
    beforeAll(async () => {
        c = await cw.company(['2026-01', '2026-02']);
        await createErpAccount(c.owner, c.bookId, { code: '504', label: 'Second bank account', nature: 'DEBIT', kind: 'POSTING', effectiveFrom: '2026-01-01', statementLine: 'BS.B.IV.2', controlKind: 'BANK' });
    });

    it.each<[string, Partial<CloseImportInput>, string]>([
        ['no balance at all', { balances: [] }, 'ERP_FIELD_INVALID'],
        ['more balances than one import holds', { balances: Array.from({ length: 101 }, (_, i) => ({ accountCode: String(5000 + i), balance: '1' })) }, 'ERP_FIELD_INVALID'],
        ['an account that is not a code', { balances: [{ accountCode: 'bank account!', balance: '1' }] }, 'ERP_FIELD_INVALID'],
        ['a balance with three decimals', { balances: [{ accountCode: '503', balance: '1.005' }] }, 'ERP_AMOUNT_INVALID'],
        ['one account stated twice', { balances: [{ accountCode: '503', balance: '1' }, { accountCode: '503', balance: '2' }] }, 'ERP_FIELD_INVALID'],
        ['more than 200 pending items', { pending: Array.from({ length: 201 }, (_, i) => ({ pendingCode: 'BANK_MOVEMENT', reference: `P-${i}` })) }, 'ERP_FIELD_INVALID'],
        ['a checksum that is not a SHA-256', { evidenceSha256: 'abc' }, 'ERP_FIELD_INVALID'],
        ['a month the book does not have', { periodCode: '2026-09', asOfDay: '2026-09-30' }, 'status-404'],
    ])('refuses %s, and stores nothing', async (_what, over, reason) => {
        expect(await reasonOf(importErpCloseBalances(c.clerk, input(over)))).toBe(reason);
        expect(await rows()).toBe(0);
    });

    it('states accounts in code order whatever order they came in, with the evidence checksum', async () => {
        const balances = [{ accountCode: '504', balance: '-5.50' }, { accountCode: '503', balance: '100.00' }];
        const evidenceSha256 = 'a'.repeat(64);
        const first = await importErpCloseBalances(c.clerk, input({ balances, evidenceSha256 }));
        expect(first).toMatchObject({ revision: 1, importStatus: 'PENDING_REVIEW', evidenceSha256, balances: [{ accountCode: '503', balance: '100.00' }, { accountCode: '504', balance: '-5.50' }] });
        // The same figures the other way round are the same content.
        const again = await importErpCloseBalances(c.clerk, input({ balances: [...balances].reverse(), evidenceSha256 }));
        expect(again).toMatchObject({ revision: 2, contentHash: first.contentHash });
        // The one that still waited was replaced, not left beside it.
        expect(await prisma.erpCloseImport.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({ importStatus: 'REJECTED', closedCode: 'REPLACED', version: 2 });
        expect(await reasonOf(decideErpCloseImport(c.controller, c.bookId, first.id, { decision: 'APPROVE', expectedVersion: 2 }))).toBe('ERP_CLOSE_IMPORT_STATE');
        expect((await listErpCloseImports(c.reader, c.bookId)).imports.map((i) => [i.revision, i.importStatus])).toEqual([[2, 'PENDING_REVIEW'], [1, 'REJECTED']]);
    });

    it('decides one once, at the version read, and answers the same person the same way again', async () => {
        const { id } = await importErpCloseBalances(c.clerk, input());
        const reject = { decision: 'REJECT' as const, rejectionCode: 'WRONG_FIGURES', expectedVersion: 1 };
        expect(await reasonOf(decideErpCloseImport(c.controller, c.bookId, 'not-an-id', reject))).toBe('status-404');
        expect(await reasonOf(decideErpCloseImport(c.controller, c.bookId, id, { ...reject, expectedVersion: 4 }))).toBe('ERP_STALE_VERSION');
        expect(await prisma.erpCloseImport.findUniqueOrThrow({ where: { id } })).toMatchObject({ importStatus: 'PENDING_REVIEW', version: 1 });
        const decided = await decideErpCloseImport(c.controller, c.bookId, id, reject);
        expect(decided).toMatchObject({ importStatus: 'REJECTED', closedCode: 'WRONG_FIGURES', version: 2, replayed: false });
        expect(await decideErpCloseImport(c.controller, c.bookId, id, reject)).toMatchObject({ version: 2, replayed: true });
        // Another person, or another version, is not the same request again.
        expect(await reasonOf(decideErpCloseImport(c.owner, c.bookId, id, reject))).toBe('ERP_CLOSE_IMPORT_STATE');
        expect(await reasonOf(decideErpCloseImport(c.controller, c.bookId, id, { ...reject, expectedVersion: 2 }))).toBe('ERP_CLOSE_IMPORT_STATE');
        expect(await prisma.auditLog.count({ where: { tenantId: w.T1, entityId: id, action: 'ERP_CLOSE_IMPORT_REJECTED' } })).toBe(1);
    });

    it('approves nothing once the month is closed, and still lets it be sent back', async () => {
        const { id } = await importErpCloseBalances(c.clerk, input());
        await lockPeriodForTest(prisma, (await c.period('2026-01')).id, w.user.controller);
        expect(await reasonOf(decideErpCloseImport(c.controller, c.bookId, id, { decision: 'APPROVE', expectedVersion: 1 }))).toBe('ERP_PERIOD_CLOSED');
        expect(await prisma.erpCloseImport.findUniqueOrThrow({ where: { id } })).toMatchObject({ importStatus: 'PENDING_REVIEW', version: 1 });
        const before = await rows();
        expect(await reasonOf(importErpCloseBalances(c.clerk, input()))).toBe('ERP_PERIOD_CLOSED');
        expect(await rows()).toBe(before);
        expect(await decideErpCloseImport(c.controller, c.bookId, id, { decision: 'REJECT', rejectionCode: 'WRONG_MONTH', expectedVersion: 1 })).toMatchObject({ importStatus: 'REJECTED' });
    });
});

describe('closing entries', () => {
    let c: CloseCompany;
    let runId = '';
    const lines = [closeLine('602', 'DEBIT', '90.00'), closeLine('498', 'CREDIT', '90.00')];
    const accrual: AdjustmentInput = { adjustmentKind: 'ACCRUAL', lines, reversesOn: '2026-02-01' };
    const propose = (input: AdjustmentInput = accrual) => proposeErpCloseAdjustment(c.owner, c.bookId, runId, { ...input, evidenceReference: 'NOTE-1', commandId: closeCommand() });
    const stored = (id: string) => prisma.erpCloseAdjustment.findUniqueOrThrow({ where: { id }, select: { adjustmentStatus: true, version: true, journalId: true } });
    beforeAll(async () => {
        c = await cw.company(['2026-01', '2026-02']);
        await c.post('2026-01-10', [closeLine('501', 'DEBIT', '500.00'), closeLine('702', 'CREDIT', '500.00')]);
        runId = (await startErpCloseRun(c.owner, { bookId: c.bookId, periodCode: '2026-01', commandId: closeCommand() })).id;
    });

    it.each<[string, AdjustmentInput, string]>([
        ['no lines', { adjustmentKind: 'OTHER' }, 'ERP_FIELD_INVALID'],
        ['a single line', { adjustmentKind: 'OTHER', lines: [lines[0]] }, 'ERP_FIELD_INVALID'],
        ['more lines than a journal holds', { adjustmentKind: 'OTHER', lines: Array.from({ length: 201 }, () => lines[0]) }, 'ERP_FIELD_INVALID'],
        ['a negative amount', { adjustmentKind: 'OTHER', lines: [closeLine('602', 'DEBIT', '-1.00'), lines[1]] }, 'ERP_AMOUNT_INVALID'],
        ['an account that is not a code', { adjustmentKind: 'OTHER', lines: [closeLine('rent!', 'DEBIT', '90.00'), lines[1]] }, 'ERP_FIELD_INVALID'],
        ['a remeasurement that states no rates', { adjustmentKind: 'FX_REMEASUREMENT' }, 'ERP_FIELD_INVALID'],
    ])('refuses an entry with %s, and stores nothing', async (_what, input, reason) => {
        const before = await prisma.erpCloseAdjustment.count({ where: { bookId: c.bookId } });
        expect(await reasonOf(propose(input))).toBe(reason);
        expect(await prisma.erpCloseAdjustment.count({ where: { bookId: c.bookId } })).toBe(before);
    });

    it('sends one back once: the same person asking again gets the same answer, anybody else a refusal', async () => {
        const { id } = await propose();
        const reject = { decision: 'REJECT' as const, rejectionCode: 'WRONG_AMOUNT', expectedVersion: 1 };
        expect(await reasonOf(decideErpCloseAdjustment(c.controller, c.bookId, 'not-an-id', reject))).toBe('status-404');
        expect(await reasonOf(decideErpCloseAdjustment(c.controller, c.bookId, id, { ...reject, expectedVersion: 3 }))).toBe('ERP_STALE_VERSION');
        expect(await stored(id)).toEqual({ adjustmentStatus: 'PROPOSED', version: 1, journalId: null });
        expect(await decideErpCloseAdjustment(c.controller, c.bookId, id, reject)).toMatchObject({ adjustmentStatus: 'REJECTED', closedCode: 'WRONG_AMOUNT', replayed: false });
        expect(await decideErpCloseAdjustment(c.controller, c.bookId, id, reject)).toMatchObject({ version: 2, replayed: true });
        expect(await reasonOf(decideErpCloseAdjustment(c.owner, c.bookId, id, reject))).toBe('ERP_CLOSE_ADJUSTMENT_STATE');
        expect(await reasonOf(decideErpCloseAdjustment(c.controller, c.bookId, id, { ...reject, expectedVersion: 2 }))).toBe('ERP_CLOSE_ADJUSTMENT_STATE');
        expect(await stored(id)).toEqual({ adjustmentStatus: 'REJECTED', version: 2, journalId: null });
    });

    it('is withdrawn at the version read, once', async () => {
        const { id } = await propose();
        expect(await reasonOf(withdrawErpCloseAdjustment(c.owner, c.bookId, id, { expectedVersion: 2 }))).toBe('ERP_STALE_VERSION');
        await withdrawErpCloseAdjustment(c.owner, c.bookId, id, { expectedVersion: 1 });
        expect(await withdrawErpCloseAdjustment(c.owner, c.bookId, id, { expectedVersion: 1 })).toMatchObject({ adjustmentStatus: 'WITHDRAWN', version: 2, replayed: true });
        expect(await reasonOf(decideErpCloseAdjustment(c.controller, c.bookId, id, { decision: 'APPROVE', expectedVersion: 2 }))).toBe('ERP_CLOSE_ADJUSTMENT_STATE');
        expect(await prisma.auditLog.count({ where: { tenantId: w.T1, entityId: id, action: 'ERP_CLOSE_ADJUSTMENT_WITHDRAWN' } })).toBe(1);
    });

    it('answers a repeated approval with the posted entry, and refuses a second approver', async () => {
        const { id } = await propose({ adjustmentKind: 'OTHER', lines });
        const approve = { decision: 'APPROVE' as const, expectedVersion: 1 };
        const posted = await decideErpCloseAdjustment(c.controller, c.bookId, id, approve);
        expect(await decideErpCloseAdjustment(c.controller, c.bookId, id, approve)).toMatchObject({ journalId: posted.journalId, version: posted.version, replayed: true });
        expect(await reasonOf(decideErpCloseAdjustment(c.owner, c.bookId, id, approve))).toBe('ERP_CLOSE_ADJUSTMENT_STATE');
        expect(await reasonOf(decideErpCloseAdjustment(c.controller, c.bookId, id, { ...approve, expectedVersion: 2 }))).toBe('ERP_CLOSE_ADJUSTMENT_STATE');
        expect(await prisma.erpSourceEvent.count({ where: { bookId: c.bookId, sourceId: id } })).toBe(1);
    });

    it('says when its restricted journal was discarded, and can then be sent back', async () => {
        const { id } = await propose({ adjustmentKind: 'OTHER', lines: [lines[0], closeLine('452', 'CREDIT', '90.00')] });
        const approve = { decision: 'APPROVE' as const, expectedVersion: 1 };
        const waits = await decideErpCloseAdjustment(c.controller, c.bookId, id, approve).catch((e) => e);
        expect(waits.details).toMatchObject({ reason: 'ERP_CLOSE_ADJUSTMENT_AWAITS_JOURNAL' });
        const reject = { decision: 'REJECT' as const, rejectionCode: 'WRONG_ACCOUNT', expectedVersion: 1 };
        expect(await reasonOf(decideErpCloseAdjustment(c.controller, c.bookId, id, reject))).toBe('ERP_CLOSE_ADJUSTMENT_JOURNAL_WRITTEN');
        await discardErpJournal(c.owner, waits.details.journalId, { expectedVersion: 1 });
        const discarded = await decideErpCloseAdjustment(c.controller, c.bookId, id, approve).catch((e) => e);
        expect(discarded.details).toMatchObject({ reason: 'ERP_CLOSE_ADJUSTMENT_DISCARDED', journalId: waits.details.journalId });
        expect(await stored(id)).toEqual({ adjustmentStatus: 'PROPOSED', version: 1, journalId: null });
        expect(await decideErpCloseAdjustment(c.controller, c.bookId, id, reject)).toMatchObject({ adjustmentStatus: 'REJECTED' });
        expect((await listErpCloseAdjustments(c.reader, c.bookId, runId)).adjustments.find((a) => a.id === id)).toMatchObject({ adjustmentStatus: 'REJECTED', journalId: null });
    });

    it('takes nothing back in a month the book does not have, or in one that is closed', async () => {
        const before = await prisma.erpJournal.count({ where: { bookId: c.bookId } });
        expect(await reasonOf(postDueErpCloseReversals(c.owner, c.bookId, { periodCode: '2026-09' }))).toBe('status-404');
        await lockPeriodForTest(prisma, (await c.period('2026-01')).id, w.user.controller);
        expect(await reasonOf(postDueErpCloseReversals(c.owner, c.bookId, { periodCode: '2026-01' }))).toBe('ERP_PERIOD_CLOSED');
        expect(await prisma.erpJournal.count({ where: { bookId: c.bookId } })).toBe(before);
    });
});

describe('reopening a month', () => {
    let c: CloseCompany;
    const request = (periodCode: string, periodVersion: number) => requestErpPeriodReopening(c.owner, {
        bookId: c.bookId, periodCode, periodVersion, requestCode: 'ERROR_CORRECTION', evidenceReference: 'NOTE-1', commandId: closeCommand(),
    });
    // An empty month closes without a close run.
    beforeAll(async () => {
        c = await cw.company(['2026-01', '2026-02']);
        await closeErpFiscalPeriod(c.controller, (await c.period('2026-01')).id, { expectedVersion: 1 });
    });

    it('is asked only of a closed month of the book, at the version read', async () => {
        expect(await reasonOf(request('2026-09', 1))).toBe('status-404');
        expect(await reasonOf(request('2026-02', 1))).toBe('ERP_PERIOD_NOT_CLOSED');
        expect(await reasonOf(request('2026-01', 1))).toBe('ERP_STALE_VERSION');
        expect((await listErpPeriodReopenings(c.reader, c.bookId)).reopenings).toEqual([]);
        expect(await reasonOf(listErpPeriodReopenings(c.reader, c.bookId, { periodCode: 'January' }))).toBe('ERP_FIELD_INVALID');
    });

    it('is withdrawn by the person who asked, at the version read, once', async () => {
        const { id } = await request('2026-01', 2);
        expect(await reasonOf(withdrawErpPeriodReopening(c.owner, c.bookId, 'not-an-id', { expectedVersion: 1 }))).toBe('status-404');
        expect(await reasonOf(withdrawErpPeriodReopening(c.controller, c.bookId, id, { expectedVersion: 1 }))).toBe('ERP_REOPENING_NOT_REQUESTER');
        expect(await reasonOf(withdrawErpPeriodReopening(c.owner, c.bookId, id, { expectedVersion: 5 }))).toBe('ERP_STALE_VERSION');
        await withdrawErpPeriodReopening(c.owner, c.bookId, id, { expectedVersion: 1 });
        expect(await withdrawErpPeriodReopening(c.owner, c.bookId, id, { expectedVersion: 1 })).toMatchObject({ reopeningStatus: 'WITHDRAWN', version: 2, replayed: true });
        expect(await reasonOf(withdrawErpPeriodReopening(c.owner, c.bookId, id, { expectedVersion: 2 }))).toBe('ERP_REOPENING_STATE');
        expect(await c.period('2026-01')).toMatchObject({ status: 'CLOSED', version: 2 });
    });

    it('opens a month that closed without a run, naming none', async () => {
        const asked = await request('2026-01', 2);
        expect(asked.closeRunId).toBeNull();
        const approve = { decision: 'APPROVE' as const, expectedVersion: 1 };
        expect(await reasonOf(decideErpPeriodReopening(c.controller, c.bookId, asked.id, { ...approve, expectedVersion: 2 }))).toBe('ERP_STALE_VERSION');
        expect(await c.period('2026-01')).toMatchObject({ status: 'CLOSED', version: 2 });
        expect(await decideErpPeriodReopening(c.controller, c.bookId, asked.id, approve)).toMatchObject({ reopeningStatus: 'APPROVED', closeRunId: null, replayed: false });
        expect(await decideErpPeriodReopening(c.controller, c.bookId, asked.id, approve)).toMatchObject({ version: 2, replayed: true });
        expect(await reasonOf(decideErpPeriodReopening(c.controller, c.bookId, asked.id, { decision: 'REJECT', rejectionCode: 'NOT_NEEDED', expectedVersion: 2 }))).toBe('ERP_REOPENING_STATE');
        expect(await c.period('2026-01')).toMatchObject({ status: 'OPEN', version: 3 });
        expect(await prisma.erpCloseRun.count({ where: { bookId: c.bookId } })).toBe(0);
        await c.post('2026-01-31', [closeLine('501', 'DEBIT', '1.00'), closeLine('702', 'CREDIT', '1.00')]);
    });
});
