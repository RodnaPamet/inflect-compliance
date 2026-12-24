/**
 * Closing entries (Inflect Business P18.2) against the real database: one
 * person proposes, another approves, the journal posts once, and what an
 * entry says it takes back is taken back once, on its day.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { closeCommand, closeLine, closeWorld, type CloseCompany } from '../helpers/erp-close';
import { createErpCustomer } from '@/app-layer/usecases/erp/master-records';
import { postErpJournal, reverseErpJournal } from '@/app-layer/usecases/erp/journals';
import {
    decideErpCloseAdjustment, listErpCloseAdjustments, postDueErpCloseReversals, proposeErpCloseAdjustment, withdrawErpCloseAdjustment,
} from '@/app-layer/usecases/erp/close/adjustments';
import type { AdjustmentInput } from '@/app-layer/usecases/erp/close/adjustment-content';
import { getErpCloseRun, startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpcladj', { explicitT1: true });
const cw = closeWorld(prisma, w);

const start = async (c: CloseCompany, periodCode: string) => (await startErpCloseRun(c.owner, { bookId: c.bookId, periodCode, commandId: closeCommand() })).id;
const propose = (c: CloseCompany, runId: string, input: AdjustmentInput, commandId = closeCommand()) =>
    proposeErpCloseAdjustment(c.owner, c.bookId, runId, { ...input, evidenceReference: 'NOTE-1', commandId });
const approve = (c: CloseCompany, id: string, expectedVersion = 1) => decideErpCloseAdjustment(c.controller, c.bookId, id, { decision: 'APPROVE', expectedVersion });
const rent = [closeLine('602', 'DEBIT', '90.00'), closeLine('498', 'CREDIT', '90.00')];
const accrual: AdjustmentInput = { adjustmentKind: 'ACCRUAL', lines: rent, reversesOn: '2026-02-01' };

async function blockersOf(c: CloseCompany, runId: string, code: string): Promise<string[]> {
    const item = (await getErpCloseRun(c.owner, c.bookId, runId)).items.find((i) => i.itemCode === code);
    return ((item?.reading as { blockers: Array<{ code: string; ref?: string }> } | null)?.blockers ?? []).map((b) => b.code);
}

/** What an account holds, a debit positive, over posted journals. */
async function balance(c: CloseCompany, code: string): Promise<number> {
    const sum = await prisma.erpJournalLine.aggregate({ where: { bookId: c.bookId, account: { code }, journal: { status: 'POSTED' } }, _sum: { debitMinor: true, creditMinor: true } });
    return Number(sum._sum.debitMinor ?? 0) - Number(sum._sum.creditMinor ?? 0);
}

beforeAll(async () => w.setUp());
afterAll(async () => {
    await cw.tearDown();
    await prisma.$disconnect();
});

describe('an accrual', () => {
    let c: CloseCompany;
    let runId = '';
    let id = '';
    beforeAll(async () => {
        c = await cw.company(['2026-01', '2026-02']);
        await c.post('2026-01-10', [closeLine('501', 'DEBIT', '500.00'), closeLine('702', 'CREDIT', '500.00')]);
        runId = await start(c, '2026-01');
    });

    it('is proposed once and holds the month until it is decided', async () => {
        const commandId = closeCommand();
        const proposed = await propose(c, runId, accrual, commandId);
        id = proposed.id;
        expect(proposed).toMatchObject({ adjustmentNo: 1, adjustmentStatus: 'PROPOSED', reversesOn: '2026-02-01', replayed: false, lines: [{ accountCode: '602', amount: '90.00' }, {}] });
        expect(await propose(c, runId, accrual, commandId)).toMatchObject({ id, replayed: true });
        expect(await reasonOf(propose(c, runId, { ...accrual, reversesOn: '2026-02-02' }, commandId))).toBe('ERP_COMMAND_REUSED');
        expect(await blockersOf(c, runId, 'ACCRUALS')).toEqual(['ADJUSTMENT_NOT_DECIDED']);
        expect(await balance(c, '602')).toBe(0);
    });

    it.each<[string, AdjustmentInput, string]>([
        ['sides that differ', { ...accrual, lines: [rent[0], closeLine('498', 'CREDIT', '89.99')] }, 'ERP_CLOSE_ADJUSTMENT_UNBALANCED'],
        ['a control account', { ...accrual, lines: [closeLine('503', 'DEBIT', '1'), closeLine('498', 'CREDIT', '1')] }, 'ERP_CLOSE_ACCOUNT_CONTROL'],
        ['an account the book does not have', { ...accrual, lines: [closeLine('999', 'DEBIT', '1'), closeLine('498', 'CREDIT', '1')] }, 'ERP_CLOSE_ACCOUNT_UNKNOWN'],
        ['a day inside the month', { ...accrual, reversesOn: '2026-01-31' }, 'ERP_CLOSE_REVERSAL_DAY'],
        ['a tax charge that takes itself back', { ...accrual, adjustmentKind: 'CORPORATE_TAX' }, 'ERP_CLOSE_REVERSAL_DAY'],
        ['a year-end transfer in January', { adjustmentKind: 'CLOSING_TRANSFER', resultAccountCode: '123' }, 'ERP_CLOSE_NOT_YEAR_END'],
    ])('refuses %s', async (_what, input, reason) => expect(await reasonOf(propose(c, runId, input))).toBe(reason));

    it('is approved by somebody else, and posts one journal however often it is asked', async () => {
        expect(await reasonOf(decideErpCloseAdjustment(c.owner, c.bookId, id, { decision: 'APPROVE', expectedVersion: 1 }))).toBe('ERP_CLOSE_ADJUSTMENT_SELF_APPROVAL');
        await expect(decideErpCloseAdjustment(c.clerk, c.bookId, id, { decision: 'APPROVE', expectedVersion: 1 })).rejects.toMatchObject({ status: 403 });
        expect(await reasonOf(approve(c, id, 7))).toBe('ERP_STALE_VERSION');
        const answers = await Promise.all([approve(c, id), approve(c, id)]);
        expect(new Set(answers.map((a) => a.journalId)).size).toBe(1);
        expect(answers.map((a) => a.adjustmentStatus)).toEqual(['POSTED', 'POSTED']);
        expect(await balance(c, '602')).toBe(9000);
        expect(await prisma.erpJournal.count({ where: { bookId: c.bookId, source: { sourceId: id } } })).toBe(1);
        expect(await blockersOf(c, runId, 'ACCRUALS')).toEqual([]);
        expect(await reasonOf(withdrawErpCloseAdjustment(c.owner, c.bookId, id, { expectedVersion: 2 }))).toBe('ERP_CLOSE_ADJUSTMENT_STATE');
    });

    it('is taken back once in the month it names, which cannot close before', async () => {
        const { freezeErpCloseRun, lockErpCloseRun } = await import('@/app-layer/usecases/erp/close/lock');
        await c.signAll(runId);
        const frozen = await freezeErpCloseRun(c.owner, c.bookId, runId, { expectedVersion: 1 });
        await lockErpCloseRun(c.controller, c.bookId, runId, { expectedVersion: frozen.version });
        const next = await start(c, '2026-02');
        expect(await blockersOf(c, next, 'UNPOSTED')).toEqual(['REVERSAL_DUE']);
        const both = await Promise.all([1, 2].map(() => postDueErpCloseReversals(c.owner, c.bookId, { periodCode: '2026-02' })));
        expect(both.every((r) => r.remaining === 0 && r.awaiting.length === 0)).toBe(true);
        expect(await postDueErpCloseReversals(c.owner, c.bookId, { periodCode: '2026-02' })).toEqual({ periodCode: '2026-02', reversed: [], awaiting: [], remaining: 0 });
        expect(await balance(c, '602')).toBe(0);
        const journals = await prisma.erpJournal.findMany({ where: { bookId: c.bookId, source: { sourceId: id } }, orderBy: { entryDate: 'asc' }, select: { entryDate: true } });
        expect(journals.map((j) => j.entryDate.toISOString().slice(0, 10))).toEqual(['2026-01-31', '2026-02-01']);
        expect(await blockersOf(c, next, 'UNPOSTED')).toEqual([]);
        expect(await reasonOf(postDueErpCloseReversals(c.owner, c.bookId, { periodCode: '2026-01' }))).toBe('ERP_PERIOD_CLOSED');
    });
});

describe('an entry that does not go through', () => {
    let c: CloseCompany;
    let runId = '';
    beforeAll(async () => {
        c = await cw.company(['2026-01', '2026-02']);
        runId = await start(c, '2026-01');
    });

    it('is sent back with a code, or withdrawn by its proposer alone', async () => {
        const [one, two] = [await propose(c, runId, accrual), await propose(c, runId, accrual)];
        const sentBack = await decideErpCloseAdjustment(c.controller, c.bookId, one.id, { decision: 'REJECT', rejectionCode: 'NOT_NEEDED', expectedVersion: 1 });
        expect([sentBack.adjustmentStatus, sentBack.closedCode, sentBack.journalId]).toEqual(['REJECTED', 'NOT_NEEDED', null]);
        expect(await reasonOf(approve(c, one.id, 2))).toBe('ERP_CLOSE_ADJUSTMENT_STATE');
        expect(await reasonOf(withdrawErpCloseAdjustment(c.controller, c.bookId, two.id, { expectedVersion: 1 }))).toBe('ERP_CLOSE_NOT_PROPOSER');
        expect((await withdrawErpCloseAdjustment(c.owner, c.bookId, two.id, { expectedVersion: 1 })).adjustmentStatus).toBe('WITHDRAWN');
        expect((await listErpCloseAdjustments(c.reader, c.bookId, runId)).adjustments.map((a) => a.adjustmentStatus)).toEqual(['WITHDRAWN', 'REJECTED']);
        expect(await prisma.erpJournal.count({ where: { bookId: c.bookId } })).toBe(0);
    });

    it('waits for its journal when an account is restricted, and finishes when asked again', async () => {
        const tax = await propose(c, runId, { adjustmentKind: 'CORPORATE_TAX', lines: [closeLine('601', 'DEBIT', '10.00'), closeLine('452', 'CREDIT', '10.00')] });
        const refusal = await approve(c, tax.id).catch((e) => e);
        expect(refusal.details.reason).toBe('ERP_CLOSE_ADJUSTMENT_AWAITS_JOURNAL');
        expect(await reasonOf(decideErpCloseAdjustment(c.controller, c.bookId, tax.id, { decision: 'REJECT', rejectionCode: 'NOT_NEEDED', expectedVersion: 1 }))).toBe('ERP_CLOSE_ADJUSTMENT_JOURNAL_WRITTEN');
        const draft = await prisma.erpJournal.findUniqueOrThrow({ where: { id: refusal.details.journalId } });
        await postErpJournal(c.owner, draft.id, { expectedVersion: draft.version });
        expect(await approve(c, tax.id)).toMatchObject({ adjustmentStatus: 'POSTED', journalId: draft.id, reversesOn: null });
    });

    it('that a person reversed by hand is not taken back a second time', async () => {
        const entry = await approve(c, (await propose(c, runId, accrual)).id);
        const reversal = await reverseErpJournal(c.owner, entry.journalId as string, { commandId: closeCommand(), entryDate: '2026-01-31' });
        await postErpJournal(c.controller, reversal.id, { expectedVersion: 1 });
        const back = await postDueErpCloseReversals(c.owner, c.bookId, { periodCode: '2026-02' });
        expect(back.reversed).toEqual([{ adjustmentId: entry.id, journalId: reversal.id }]);
        expect(await balance(c, '602')).toBe(0);
    });

    it('never leaves its row to a direct write', async () => {
        const row = await propose(c, runId, accrual);
        const said = async (data: Record<string, unknown>) => prisma.erpCloseAdjustment.update({ where: { id: row.id }, data }).then(() => 'accepted', (e: Error) => e.message.match(/ERP_[A-Z_]+/g)?.pop());
        expect(await said({ contentHash: 'f'.repeat(64), version: 2 })).toBe('ERP_CLOSE_ADJUSTMENT_FIXED');
        expect(await said({ adjustmentStatus: 'POSTED', journalId: 'nothing', decidedByUserId: w.user.controller, decidedAt: new Date(), version: 2 })).toBe('ERP_CLOSE_ADJUSTMENT_JOURNAL');
    });
});

describe('foreign balances at the closing rate', () => {
    let c: CloseCompany;
    let runId = '';
    const remeasure = (usd: string): AdjustmentInput => ({
        adjustmentKind: 'FX_REMEASUREMENT', remeasurement: { rates: [{ currency: 'USD', rate: usd }], valuation: { bank: '508', receivable: '498' }, gain: '724', loss: '624' },
    });

    beforeAll(async () => {
        c = await cw.company(['2026-01', '2026-02']);
        const { id: customerId } = await createErpCustomer(c.clerk, { legalName: 'Synthetic Buyer Inc', countryCode: 'US' });
        await c.post('2026-01-10', [
            { ...closeLine('411', 'DEBIT', '100.00'), currency: 'USD', rate: '0.9', customerId }, closeLine('702', 'CREDIT', '90.00'),
        ], 'RECEIVABLE');
        await c.post('2026-01-12', [{ ...closeLine('503', 'DEBIT', '200.00'), currency: 'USD', rate: '0.9' }, closeLine('702', 'CREDIT', '180.00')], 'BANK');
        runId = await start(c, '2026-01');
    });

    it('are remeasured against valuation accounts, never the control accounts', async () => {
        expect(await blockersOf(c, runId, 'FX_REMEASUREMENT')).toEqual(['NOT_REMEASURED', 'NOT_REMEASURED']);
        expect(await reasonOf(propose(c, runId, { ...remeasure('0.95'), remeasurement: { ...remeasure('0.95').remeasurement!, rates: [] } }))).toBe('ERP_CLOSE_RATE_MISSING');
        expect(await reasonOf(propose(c, runId, { ...remeasure('0.95'), remeasurement: { ...remeasure('0.95').remeasurement!, valuation: { receivable: '498' } } }))).toBe('ERP_CLOSE_VALUATION_MISSING');
        expect(await reasonOf(propose(c, runId, { ...remeasure('0.95'), remeasurement: { ...remeasure('0.95').remeasurement!, gain: '498' } }))).toBe('ERP_CLOSE_ACCOUNT_LINE');
        const entry = await propose(c, runId, remeasure('0.95'));
        expect(entry.reversesOn).toBe('2026-02-01');
        await approve(c, entry.id);
        expect([await balance(c, '498'), await balance(c, '508'), await balance(c, '724')]).toEqual([500, 1000, -1500]);
        expect([await balance(c, '411'), await balance(c, '503')]).toEqual([9000, 18000]);
        expect(await blockersOf(c, runId, 'FX_REMEASUREMENT')).toEqual([]);
    });

    it('are remeasured again when a balance moved, for the difference only', async () => {
        await c.post('2026-01-20', [{ ...closeLine('503', 'DEBIT', '100.00'), currency: 'USD', rate: '0.9' }, closeLine('702', 'CREDIT', '90.00')], 'BANK');
        expect(await blockersOf(c, runId, 'FX_REMEASUREMENT')).toEqual(['NOT_REMEASURED', 'NOT_REMEASURED']);
        const entry = await propose(c, runId, remeasure('0.95'));
        expect(entry.lines.map((l) => [l.accountCode, l.side, l.amount])).toEqual([['508', 'DEBIT', '5.00'], ['724', 'CREDIT', '5.00']]);
        await approve(c, entry.id);
        await postDueErpCloseReversals(c.owner, c.bookId, { periodCode: '2026-02' });
        expect([await balance(c, '498'), await balance(c, '508'), await balance(c, '724')]).toEqual([0, 0, 0]);
    });
});

describe('the year-end transfer', () => {
    it('is computed again before it posts, and leaves income and expense at zero', async () => {
        const c = await cw.company(['2026-12']);
        await c.post('2026-12-05', [closeLine('501', 'DEBIT', '500.00'), closeLine('702', 'CREDIT', '500.00')]);
        await c.post('2026-12-06', [closeLine('601', 'DEBIT', '120.00'), closeLine('501', 'CREDIT', '120.00')]);
        const runId = await start(c, '2026-12');
        const transfer: AdjustmentInput = { adjustmentKind: 'CLOSING_TRANSFER', resultAccountCode: '123' };
        expect(await blockersOf(c, runId, 'CLOSING_TRANSFER')).toEqual(['RESULT_NOT_TRANSFERRED', 'RESULT_NOT_TRANSFERRED']);
        const early = await propose(c, runId, transfer);
        await c.post('2026-12-07', [closeLine('601', 'DEBIT', '30.00'), closeLine('501', 'CREDIT', '30.00')]);
        expect(await reasonOf(approve(c, early.id))).toBe('ERP_CLOSE_ADJUSTMENT_OUTDATED');
        await withdrawErpCloseAdjustment(c.owner, c.bookId, early.id, { expectedVersion: 1 });
        const entry = await propose(c, runId, transfer);
        expect(entry.lines.map((l) => [l.accountCode, l.side, l.amount])).toEqual([['601', 'CREDIT', '150.00'], ['702', 'DEBIT', '500.00'], ['123', 'CREDIT', '350.00']]);
        await approve(c, entry.id);
        expect([await balance(c, '601'), await balance(c, '702'), await balance(c, '123')]).toEqual([0, 0, -35000]);
        expect(await reasonOf(propose(c, runId, transfer))).toBe('ERP_CLOSE_NOTHING_TO_TRANSFER');
        await c.signAll(runId);
        const { freezeErpCloseRun, lockErpCloseRun, getErpCloseSnapshot } = await import('@/app-layer/usecases/erp/close/lock');
        const frozen = await freezeErpCloseRun(c.owner, c.bookId, runId, { expectedVersion: 1 });
        expect((await getErpCloseSnapshot(c.owner, c.bookId, runId, 1)).frozen.resultBeforeTaxMinor).toBe('35000');
        expect((await lockErpCloseRun(c.controller, c.bookId, runId, { expectedVersion: frozen.version })).closeStatus).toBe('LOCKED');
    });
});
