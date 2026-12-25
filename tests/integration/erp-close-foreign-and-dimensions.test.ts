/**
 * What the month close computes from the books by itself, against the real
 * database: exchange differences on receivables, payables and bank accounts,
 * the year-end transfer of accounts that ask for dimensions, and what each
 * source says of a book kept in two currencies.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { closeCommand, closeLine, closeWorld, type CloseCompany } from '../helpers/erp-close';
import { runInTenantContext } from '@/lib/db-context';
import { createErpAccount, createErpDimensionValue, updateErpAccount, updateErpDimensionValue } from '@/app-layer/usecases/erp/ledger-accounts';
import { createErpCustomer, createErpSupplier } from '@/app-layer/usecases/erp/master-records';
import { postErpSourceEvent, type ErpSourcePostingInput } from '@/app-layer/usecases/erp/journals';
import { decideErpCloseAdjustment, proposeErpCloseAdjustment } from '@/app-layer/usecases/erp/close/adjustments';
import type { AdjustmentInput, RemeasurementInput } from '@/app-layer/usecases/erp/close/adjustment-content';
import { readForeignBalancesInTx } from '@/app-layer/usecases/erp/close/foreign-balances';
import { startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';
import { readCloseScopeInTx, type CloseScope } from '@/app-layer/usecases/erp/close/scope';
import { readProvisionalCloseInTx } from '@/app-layer/usecases/erp/close/snapshot';
import { readSubledgerInTx } from '@/app-layer/usecases/erp/close/sources/subledger';
import { readUnpostedInTx } from '@/app-layer/usecases/erp/close/sources/unposted';
import { readCloseStepInTx } from '@/app-layer/usecases/erp/close/steps';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpclfx', { explicitT1: true });
const cw = closeWorld(prisma, w);

type PostedLine = ErpSourcePostingInput['lines'][number];
type Side = 'DEBIT' | 'CREDIT';

const foreign = (accountCode: string, side: Side, amount: string, currency: string, rate: string): PostedLine => ({ ...closeLine(accountCode, side, amount), currency, rate });

/** Post an entry whose lines name a supplier or a dimension, which the fixture's own lines do not. */
async function postLines(c: CloseCompany, entryDate: string, lines: PostedLine[], subledger?: ErpSourcePostingInput['subledger']): Promise<void> {
    const eventId = closeCommand();
    await postErpSourceEvent(c.owner, c.bookId, {
        eventId, sourceSystem: 'TEST', documentType: 'ENTRY', sourceId: eventId, revision: 1, effectType: 'POST', entryDate, lines, ...(subledger ? { subledger } : {}),
    });
}

const start = async (c: CloseCompany, periodCode: string) => (await startErpCloseRun(c.owner, { bookId: c.bookId, periodCode, commandId: closeCommand() })).id;
const propose = (c: CloseCompany, runId: string, input: AdjustmentInput) =>
    proposeErpCloseAdjustment(c.owner, c.bookId, runId, { ...input, evidenceReference: 'NOTE-1', commandId: closeCommand() });
const approve = (c: CloseCompany, id: string) => decideErpCloseAdjustment(c.controller, c.bookId, id, { decision: 'APPROVE', expectedVersion: 1 });
const entries = (c: CloseCompany) => prisma.erpCloseAdjustment.count({ where: { bookId: c.bookId } });

/** Ask a reader of the month as the close asks it: in the owner's own transaction. */
const read = <T>(c: CloseCompany, periodCode: string, ask: (db: Parameters<Parameters<typeof runInTenantContext>[1]>[0], scope: CloseScope) => Promise<T>) =>
    runInTenantContext(c.owner, async (db) => ask(db, await readCloseScopeInTx(db, w.T1, c.bookId, periodCode)));

/** What an account holds over posted journals, a debit positive. */
async function balance(c: CloseCompany, code: string): Promise<number> {
    const sum = await prisma.erpJournalLine.aggregate({ where: { bookId: c.bookId, account: { code }, journal: { status: 'POSTED' } }, _sum: { debitMinor: true, creditMinor: true } });
    return (sum._sum.debitMinor ?? 0) - (sum._sum.creditMinor ?? 0);
}

beforeAll(async () => w.setUp());
afterAll(async () => {
    await cw.tearDown([
        (q) => prisma.erpAllocation.deleteMany(q), (q) => prisma.erpOpenItem.deleteMany(q), (q) => prisma.erpSourceEvent.deleteMany(q),
        (q) => prisma.erpJournalLine.deleteMany(q), (q) => prisma.erpJournal.deleteMany(q), (q) => prisma.erpDimensionValue.deleteMany(q), (q) => prisma.erpSupplier.deleteMany(q),
    ]);
    await prisma.$disconnect();
});

describe('a month that ends with foreign receivables, payables and bank money', () => {
    let c: CloseCompany;
    let runId = '';
    const remeasurement: RemeasurementInput = {
        rates: [{ currency: 'USD', rate: '1.00' }, { currency: 'CHF', rate: '1.10' }], valuation: { receivable: '498', payable: '498', bank: '508' }, gain: '724', loss: '624',
    };
    const fx = (over: Partial<RemeasurementInput> = {}): AdjustmentInput => ({ adjustmentKind: 'FX_REMEASUREMENT', remeasurement: { ...remeasurement, ...over } });

    beforeAll(async () => {
        c = await cw.company(['2026-01', '2026-02']);
        await createErpAccount(c.owner, c.bookId, { code: '401', label: 'Suppliers', nature: 'CREDIT', kind: 'POSTING', effectiveFrom: '2026-01-01', statementLine: 'BS.E.4', controlKind: 'PAYABLE' });
        await createErpAccount(c.owner, c.bookId, { code: '990', label: 'Not placed yet', nature: 'DEBIT', kind: 'POSTING', effectiveFrom: '2026-01-01' });
        const customerId = (await createErpCustomer(c.clerk, { legalName: 'Buyer Inc', countryCode: 'US' })).id;
        const supplierId = (await createErpSupplier(c.clerk, { legalName: 'Seller AG', countryCode: 'CH' })).id;
        // Two invoices of one currency at two rates, two bills in two currencies, and dollars in the bank.
        await postLines(c, '2026-01-05', [{ ...foreign('411', 'DEBIT', '100.00', 'USD', '0.9'), customerId }, closeLine('702', 'CREDIT', '90.00')], 'RECEIVABLE');
        await postLines(c, '2026-01-12', [{ ...foreign('411', 'DEBIT', '50.00', 'USD', '0.8'), customerId }, closeLine('702', 'CREDIT', '40.00')], 'RECEIVABLE');
        await postLines(c, '2026-01-06', [closeLine('602', 'DEBIT', '180.00'), { ...foreign('401', 'CREDIT', '200.00', 'USD', '0.9'), supplierId }], 'PAYABLE');
        await postLines(c, '2026-01-07', [closeLine('602', 'DEBIT', '105.00'), { ...foreign('401', 'CREDIT', '100.00', 'CHF', '1.05'), supplierId }], 'PAYABLE');
        await postLines(c, '2026-01-08', [foreign('503', 'DEBIT', '100.00', 'USD', '0.9'), closeLine('702', 'CREDIT', '90.00')], 'BANK');
        // Francs that came in and went out at one rate leave nothing to remeasure.
        await postLines(c, '2026-01-09', [foreign('503', 'DEBIT', '10.00', 'CHF', '1.05'), closeLine('702', 'CREDIT', '10.50')], 'BANK');
        await postLines(c, '2026-01-10', [closeLine('601', 'DEBIT', '10.50'), foreign('503', 'CREDIT', '10.00', 'CHF', '1.05')], 'BANK');
        runId = await start(c, '2026-01');
    });

    it('adds up each kind and currency, a debt negative, and leaves out what is settled', async () => {
        expect(await read(c, '2026-01', readForeignBalancesInTx)).toEqual([
            { balanceKind: 'BANK', currency: 'USD', foreignMinor: '10000', carryingMinor: '9000' },
            { balanceKind: 'PAYABLE', currency: 'CHF', foreignMinor: '-10000', carryingMinor: '-10500' },
            { balanceKind: 'PAYABLE', currency: 'USD', foreignMinor: '-20000', carryingMinor: '-18000' },
            { balanceKind: 'RECEIVABLE', currency: 'USD', foreignMinor: '15000', carryingMinor: '13000' },
        ]);
    });

    it.each<[string, Partial<RemeasurementInput>, string]>([
        ['one currency stated twice', { rates: [...remeasurement.rates, { currency: 'USD', rate: '1.01' }] }, 'ERP_CLOSE_RATE_INVALID'],
        ['a rate that is not a number', { rates: [{ currency: 'USD', rate: 'one' }] }, 'ERP_CLOSE_RATE_INVALID'],
        ['a currency left without a rate', { rates: [remeasurement.rates[0]] }, 'ERP_CLOSE_RATE_MISSING'],
        ['no account for the payables', { valuation: { receivable: '498', bank: '508' } }, 'ERP_CLOSE_VALUATION_MISSING'],
        ['a gain on a balance sheet account', { gain: '498' }, 'ERP_CLOSE_ACCOUNT_LINE'],
        ['a gain on an account no statement line names', { gain: '990' }, 'ERP_CLOSE_ACCOUNT_LINE'],
        ['a loss on an account no statement line names', { loss: '990' }, 'ERP_CLOSE_ACCOUNT_LINE'],
        ['differences kept on an income account', { valuation: { ...remeasurement.valuation, payable: '702' } }, 'ERP_CLOSE_ACCOUNT_LINE'],
        ['differences kept on an account no statement line names', { valuation: { ...remeasurement.valuation, payable: '990' } }, 'ERP_CLOSE_ACCOUNT_LINE'],
    ])('refuses %s, and proposes nothing', async (_what, over, reason) => {
        expect(await reasonOf(propose(c, runId, fx(over)))).toBe(reason);
        expect(await entries(c)).toBe(0);
    });

    it('is the same entry whichever currency is stated first, and posts gains apart from losses', async () => {
        const one = await propose(c, runId, fx());
        const other = await propose(c, runId, fx({ rates: [...remeasurement.rates].reverse() }));
        expect(other.contentHash).toBe(one.contentHash);
        expect(one.reversesOn).toBe('2026-02-01');
        expect(one.remeasurement?.differences.map((d) => [d.balanceKind, d.currency, d.differenceMinor])).toEqual([
            ['BANK', 'USD', '1000'], ['PAYABLE', 'CHF', '-500'], ['PAYABLE', 'USD', '-2000'], ['RECEIVABLE', 'USD', '2000'],
        ]);
        const controls = [await balance(c, '411'), await balance(c, '401'), await balance(c, '503')];
        await approve(c, one.id);
        expect([await balance(c, '724'), await balance(c, '624'), await balance(c, '498'), await balance(c, '508')]).toEqual([-3000, 2500, -500, 1000]);
        expect([await balance(c, '411'), await balance(c, '401'), await balance(c, '503')]).toEqual(controls);
        // The twin was computed before the first one posted, so it no longer says what the books say.
        expect(await reasonOf(approve(c, other.id))).toBe('ERP_CLOSE_ADJUSTMENT_OUTDATED');
    });

    it('compares both sides, and calls a control balance without items a difference', async () => {
        const [scope, payables, noLedger, noItems] = await read(c, '2026-01', async (db, s) => {
            const receivable = s.ledger.find((l) => l.accountCode === '411');
            if (!receivable) throw new Error('the month holds receivables');
            const bare = { ...receivable, accountId: 'account-without-items', accountCode: '412' };
            return [s, await readSubledgerInTx(db, s, 'PAYABLE'), await readSubledgerInTx(db, { ...s, ledger: [] }, 'RECEIVABLE'), await readSubledgerInTx(db, { ...s, ledger: [bare] }, 'RECEIVABLE')] as const;
        });
        expect(scope.currency).toBe('EUR');
        expect(payables).toMatchObject({ agrees: true, figures: [{ accountCode: '401', ledgerMinor: '-28500', sourceMinor: '-28500', differenceMinor: '0' }] });
        expect(noLedger).toMatchObject({ agrees: false, figures: [{ accountCode: '411', ledgerMinor: '0', sourceMinor: '13000', differenceMinor: '-13000' }] });
        expect(noItems.agrees).toBe(false);
        expect(noItems.figures.map((f) => [f.ledgerMinor, f.sourceMinor])).toEqual(expect.arrayContaining([['13000', '0'], ['0', '13000']]));
    });
});

describe('a foreign bank balance as the month goes on', () => {
    let c: CloseCompany;
    let runId = '';
    const fx = (rate?: string): AdjustmentInput => ({
        adjustmentKind: 'FX_REMEASUREMENT', remeasurement: { rates: rate ? [{ currency: 'USD', rate }] : [], valuation: { bank: '508' }, gain: '724', loss: '624' },
    });
    const step = () => read(c, '2026-01', (db, s) => readCloseStepInTx(db, s, 'FX_REMEASUREMENT'));
    const dollars = (side: Side, rate: string, day: string) => {
        const eur = (100 * Number(rate)).toFixed(2);
        return c.post(day, side === 'DEBIT'
            ? [{ ...closeLine('503', 'DEBIT', '100.00'), currency: 'USD', rate }, closeLine('702', 'CREDIT', eur)]
            : [closeLine('601', 'DEBIT', eur), { ...closeLine('503', 'CREDIT', '100.00'), currency: 'USD', rate }], 'BANK');
    };
    beforeAll(async () => {
        c = await cw.company(['2026-01', '2026-02']);
        runId = await start(c, '2026-01');
    });

    it('asks nothing of a month that holds no foreign money', async () => {
        expect((await step()).blockers).toEqual([]);
    });

    it('is covered at an unchanged rate by an approved entry without a journal', async () => {
        await dollars('DEBIT', '0.9', '2026-01-10');
        expect((await step()).blockers).toEqual([expect.objectContaining({ code: 'NOT_REMEASURED', ref: 'BANK USD' })]);
        const entry = await propose(c, runId, fx('0.9'));
        expect([entry.lines, entry.reversesOn]).toEqual([[], null]);
        expect(await reasonOf(decideErpCloseAdjustment(c.owner, c.bookId, entry.id, { decision: 'APPROVE', expectedVersion: 1 }))).toBe('ERP_CLOSE_ADJUSTMENT_SELF_APPROVAL');
        const journals = await prisma.erpJournal.count({ where: { bookId: c.bookId } });
        expect(await approve(c, entry.id)).toMatchObject({ adjustmentStatus: 'POSTED', journalId: null });
        expect(await prisma.erpJournal.count({ where: { bookId: c.bookId } })).toBe(journals);
        expect((await step()).blockers).toEqual([]);
    });

    it('asks to be measured again after the money left, and then takes the difference back', async () => {
        await approve(c, (await propose(c, runId, fx('0.95'))).id);
        expect([await balance(c, '508'), (await step()).blockers]).toEqual([500, []]);
        await dollars('CREDIT', '0.9', '2026-01-20');
        expect((await step()).blockers).toEqual([{ code: 'NOT_REMEASURED' }]);
        const back = await propose(c, runId, fx());
        expect(back.lines.map((l) => [l.accountCode, l.side, l.amount])).toEqual([['624', 'DEBIT', '5.00'], ['508', 'CREDIT', '5.00']]);
        await approve(c, back.id);
        expect([await balance(c, '508'), (await step()).blockers]).toEqual([0, []]);
    });

    it('measures what a payment at another rate left on the account without any dollars', async () => {
        await dollars('DEBIT', '0.9', '2026-01-21');
        await dollars('CREDIT', '0.85', '2026-01-22');
        expect(await read(c, '2026-01', readForeignBalancesInTx)).toEqual([{ balanceKind: 'BANK', currency: 'USD', foreignMinor: '0', carryingMinor: '500' }]);
        const entry = await propose(c, runId, fx('0.95'));
        expect(entry.lines.map((l) => [l.accountCode, l.side, l.amount])).toEqual([['624', 'DEBIT', '5.00'], ['508', 'CREDIT', '5.00']]);
    });

    it('is held by an entry nobody decided, also once its balance is gone', async () => {
        const other = await cw.company(['2026-01']);
        await other.post('2026-01-10', [{ ...closeLine('503', 'DEBIT', '100.00'), currency: 'USD', rate: '0.9' }, closeLine('702', 'CREDIT', '90.00')], 'BANK');
        await propose(other, await start(other, '2026-01'), fx('0.95'));
        await other.post('2026-01-11', [closeLine('601', 'DEBIT', '90.00'), { ...closeLine('503', 'CREDIT', '100.00'), currency: 'USD', rate: '0.9' }], 'BANK');
        const reading = await read(other, '2026-01', (db, s) => readCloseStepInTx(db, s, 'FX_REMEASUREMENT'));
        expect(reading.blockers.map((b) => b.code)).toEqual(['ADJUSTMENT_NOT_DECIDED', 'NOT_REMEASURED']);
    });
});

describe('the year-end transfer of accounts that ask for dimensions', () => {
    let c: CloseCompany;
    let runId = '';
    beforeAll(async () => {
        c = await cw.company(['2026-12', '2027-01']);
        const account = { kind: 'POSTING' as const, effectiveFrom: '2026-12-01' };
        await createErpAccount(c.owner, c.bookId, { ...account, code: '612', label: 'Cost by centre', nature: 'DEBIT', statementLine: 'PL.11', requiredDimensions: ['COST_CENTER'] });
        await createErpAccount(c.owner, c.bookId, { ...account, code: '703', label: 'Sales by project', nature: 'CREDIT', statementLine: 'PL.1', requiredDimensions: ['PROJECT', 'DEPARTMENT'] });
        await createErpAccount(c.owner, c.bookId, { ...account, code: '990', label: 'Not placed yet', nature: 'DEBIT' });
        for (const [dimension, code] of [['COST_CENTER', 'SOFIA'], ['COST_CENTER', 'VARNA'], ['PROJECT', 'P1'], ['PROJECT', 'P2'], ['DEPARTMENT', 'D1']] as const) {
            await createErpDimensionValue(c.owner, c.bookId, { dimension, code, label: code });
        }
        await postLines(c, '2026-12-05', [{ ...closeLine('612', 'DEBIT', '30.00'), costCenter: 'VARNA' }, closeLine('501', 'CREDIT', '30.00')]);
        await postLines(c, '2026-12-06', [{ ...closeLine('612', 'DEBIT', '20.00'), costCenter: 'SOFIA' }, closeLine('501', 'CREDIT', '20.00')]);
        await postLines(c, '2026-12-07', [closeLine('501', 'DEBIT', '70.00'), { ...closeLine('703', 'CREDIT', '70.00'), project: 'P2', department: 'D1' }]);
        await postLines(c, '2026-12-08', [closeLine('501', 'DEBIT', '40.00'), { ...closeLine('703', 'CREDIT', '40.00'), project: 'P1', department: 'D1' }]);
        await postLines(c, '2026-12-09', [closeLine('601', 'DEBIT', '10.00'), closeLine('501', 'CREDIT', '10.00')]);
        runId = await start(c, '2026-12');
    });

    it.each([['an income account', '702', 'ERP_CLOSE_RESULT_ACCOUNT'], ['an account no statement line names', '990', 'ERP_CLOSE_RESULT_ACCOUNT'], ['nothing that is a code', 'result!', 'ERP_FIELD_INVALID']])(
        'refuses to move the result to %s', async (_what, resultAccountCode, reason) => {
            expect(await reasonOf(propose(c, runId, { adjustmentKind: 'CLOSING_TRANSFER', resultAccountCode }))).toBe(reason);
            expect(await entries(c)).toBe(0);
        });

    it('carries the dimensions of a written entry into its journal', async () => {
        const entry = await propose(c, runId, {
            adjustmentKind: 'OTHER',
            lines: [{ ...closeLine('612', 'DEBIT', '5.00'), costCenter: 'SOFIA' }, { ...closeLine('703', 'CREDIT', '5.00'), project: 'P1', department: 'D1' }],
        });
        expect(entry.lines).toMatchObject([{ costCenter: 'SOFIA' }, { project: 'P1', department: 'D1' }]);
        const { journalId } = await approve(c, entry.id);
        const posted = await prisma.erpJournalLine.findMany({
            where: { journalId: journalId as string }, orderBy: { lineNo: 'asc' }, select: { costCenter: { select: { code: true } }, project: { select: { code: true } }, department: { select: { code: true } } },
        });
        expect(posted).toEqual([{ costCenter: { code: 'SOFIA' }, project: null, department: null }, { costCenter: null, project: { code: 'P1' }, department: { code: 'D1' } }]);
    });

    it('empties each account by each of its dimension values, in one order, and leaves the year at nothing', async () => {
        const step = () => read(c, '2026-12', (db, s) => readCloseStepInTx(db, s, 'CLOSING_TRANSFER'));
        expect((await step()).blockers.map((b) => b.ref)).toEqual(['601', '612', '703']);
        const entry = await propose(c, runId, { adjustmentKind: 'CLOSING_TRANSFER', resultAccountCode: '123' });
        expect(entry.lines.map((l) => [l.accountCode, l.side, l.amount, l.costCenter ?? null, l.project ?? null, l.department ?? null])).toEqual([
            ['601', 'CREDIT', '10.00', null, null, null], ['612', 'CREDIT', '25.00', 'SOFIA', null, null], ['612', 'CREDIT', '30.00', 'VARNA', null, null],
            ['703', 'DEBIT', '45.00', null, 'P1', 'D1'], ['703', 'DEBIT', '70.00', null, 'P2', 'D1'], ['123', 'CREDIT', '50.00', null, null, null],
        ]);
        await approve(c, entry.id);
        expect([await balance(c, '601'), await balance(c, '612'), await balance(c, '703'), await balance(c, '123')]).toEqual([0, 0, 0, -5000]);
        expect((await step()).blockers).toEqual([]);
        expect(await reasonOf(propose(c, runId, { adjustmentKind: 'CLOSING_TRANSFER', resultAccountCode: '123' }))).toBe('ERP_CLOSE_NOTHING_TO_TRANSFER');
    });
});

describe('a year-end transfer the ledger could not take as the accounts stand', () => {
    const december = { kind: 'POSTING' as const, effectiveFrom: '2026-12-01', nature: 'DEBIT' as const, statementLine: 'PL.11' };
    const transfer: AdjustmentInput = { adjustmentKind: 'CLOSING_TRANSFER', resultAccountCode: '123' };
    const refused = async (c: CloseCompany, runId: string) => {
        const error = await propose(c, runId, transfer).then(() => null, (e: { details?: unknown }) => e);
        expect(await entries(c)).toBe(0);
        return error?.details;
    };
    const settle = async (c: CloseCompany, runId: string) => {
        await approve(c, (await propose(c, runId, transfer)).id);
        expect([await balance(c, '612'), await balance(c, '123')]).toEqual([0, 3000]);
    };

    it('names an account whose dimension became required after it was posted to, and moves it once the requirement is lifted', async () => {
        const c = await cw.company(['2026-12', '2027-01']);
        const account = await createErpAccount(c.owner, c.bookId, { ...december, code: '612', label: 'Cost by centre' });
        await c.post('2026-12-05', [closeLine('612', 'DEBIT', '30.00'), closeLine('501', 'CREDIT', '30.00')]);
        const asked = await updateErpAccount(c.owner, account.id, { expectedVersion: account.version, requiredDimensions: ['COST_CENTER'] });
        const runId = await start(c, '2026-12');
        expect(await refused(c, runId)).toMatchObject({ reason: 'ERP_CLOSE_TRANSFER_DIMENSION_MISSING', accountCodes: ['612'] });
        await updateErpAccount(c.owner, account.id, { expectedVersion: asked.version, requiredDimensions: [] });
        await settle(c, runId);
    });

    it('names a dimension value switched off before the year ended, and moves it once it is switched on', async () => {
        const c = await cw.company(['2026-12', '2027-01']);
        await createErpAccount(c.owner, c.bookId, { ...december, code: '612', label: 'Cost by centre', requiredDimensions: ['COST_CENTER'] });
        const [sofia, varna] = await Promise.all(['SOFIA', 'VARNA'].map((code) => createErpDimensionValue(c.owner, c.bookId, { dimension: 'COST_CENTER', code, label: code })));
        await postLines(c, '2026-12-05', [{ ...closeLine('612', 'DEBIT', '30.00'), costCenter: 'SOFIA' }, closeLine('501', 'CREDIT', '30.00')]);
        // A value that holds nothing any more holds nothing up.
        await postLines(c, '2026-12-06', [{ ...closeLine('612', 'DEBIT', '9.00'), costCenter: 'VARNA' }, closeLine('501', 'CREDIT', '9.00')]);
        await postLines(c, '2026-12-07', [closeLine('501', 'DEBIT', '9.00'), { ...closeLine('612', 'CREDIT', '9.00'), costCenter: 'VARNA' }]);
        const off = await updateErpDimensionValue(c.owner, sofia.id, { expectedVersion: sofia.version, active: false });
        await updateErpDimensionValue(c.owner, varna.id, { expectedVersion: varna.version, active: false });
        const runId = await start(c, '2026-12');
        expect(await refused(c, runId)).toMatchObject({ reason: 'ERP_CLOSE_TRANSFER_DIMENSION_OFF', accountCodes: ['612 SOFIA'] });
        await updateErpDimensionValue(c.owner, sofia.id, { expectedVersion: off.version, active: true });
        await settle(c, runId);
    });
});

describe('a book kept in leva and then in euro', () => {
    let c: CloseCompany;
    beforeAll(async () => {
        c = await cw.company(['2025-12', '2026-01']);
        await createErpAccount(c.owner, c.bookId, { code: '412', label: 'Customers abroad', nature: 'DEBIT', kind: 'POSTING', effectiveFrom: '2025-12-01', statementLine: 'BS.B.II.1', controlKind: 'RECEIVABLE' });
        const customerId = (await createErpCustomer(c.clerk, { legalName: 'Buyer EOOD', countryCode: 'BG' })).id;
        for (const [day, code, amount] of [['2025-12-10', '412', '30.00'], ['2025-12-11', '411', '20.00'], ['2026-01-10', '412', '7.00'], ['2026-01-11', '411', '5.00']]) {
            await c.post(day, [{ ...closeLine(code, 'DEBIT', amount), customerId }, closeLine('702', 'CREDIT', amount)], 'RECEIVABLE');
        }
    });

    it('reads each account in each currency apart, and never adds the two', async () => {
        const [ledger, receivables] = await read(c, '2026-01', async (db, s) => [s.ledger, await readSubledgerInTx(db, s, 'RECEIVABLE')] as const);
        expect(ledger.map((l) => [l.currency, l.accountCode, String(l.debitMinor - l.creditMinor), String(l.monthDebitMinor - l.monthCreditMinor)])).toEqual([
            ['BGN', '411', '2000', '0'], ['BGN', '412', '3000', '0'], ['BGN', '702', '-5000', '0'],
            ['EUR', '411', '500', '500'], ['EUR', '412', '700', '700'], ['EUR', '702', '-1200', '-1200'],
        ]);
        expect(receivables.agrees).toBe(true);
        expect(receivables.figures.map((f) => [f.currency, f.accountCode, f.sourceMinor])).toEqual([['BGN', '411', '2000'], ['BGN', '412', '3000'], ['EUR', '411', '500'], ['EUR', '412', '700']]);
    });

    it('refuses an accrual of a leva month that would be taken back in euro', async () => {
        const runId = await start(c, '2025-12');
        const lines = [closeLine('602', 'DEBIT', '9.00'), closeLine('498', 'CREDIT', '9.00')];
        expect(await reasonOf(propose(c, runId, { adjustmentKind: 'ACCRUAL', lines, reversesOn: '2026-01-02' }))).toBe('ERP_CLOSE_REVERSAL_CURRENCY');
        expect(await entries(c)).toBe(0);
    });

    it('has no month before its first one, and says so', async () => {
        expect(await reasonOf(read(c, '2025-11', async () => null))).toBe('status-404');
        // A book with no month yet has nothing waiting.
        const unposted = await read(c, '2026-01', (db, s) => readUnpostedInTx(db, { ...s, bookId: 'book-without-months' }));
        expect(unposted).toMatchObject({ agrees: true, blockers: [] });
    });
});

describe('the frozen figures work may start from', () => {
    it('are none while the month is only being checked, and stay the locked ones after', async () => {
        const c = await cw.company(['2026-01', '2026-02']);
        await c.post('2026-01-10', [closeLine('501', 'DEBIT', '500.00'), closeLine('702', 'CREDIT', '500.00')]);
        const frozenOf = (periodCode: string) => runInTenantContext(c.owner, (db) => readProvisionalCloseInTx(db, w.T1, c.bookId, periodCode));
        expect(await frozenOf('2026-01')).toBeNull();
        const runId = await c.closeMonth('2026-01');
        expect(await frozenOf('2026-01')).toMatchObject({ runId, closeStatus: 'LOCKED', snapshotNo: 1, current: true, frozen: { resultBeforeTaxMinor: '50000' } });
        await start(c, '2026-02');
        expect(await frozenOf('2026-02')).toBeNull();
    });
});
