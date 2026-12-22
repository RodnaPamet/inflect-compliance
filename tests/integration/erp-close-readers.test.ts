/**
 * P18.2 — WHAT EACH LINE OF A CLOSE READS, one reader at a time, against the
 * real database: an empty month next to a month that holds a posted bill, an
 * asset, a bank payment and a draft. The close suites drive the readers
 * together through the checklist; here each one is asked alone what it found,
 * so a reader that finds nothing cannot hide behind the others.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { assetWorld, type AssetBook } from '../helpers/erp-assets-fixture';
import { closeLine, closeWorld } from '../helpers/erp-close';
import { runInTenantContext } from '@/lib/db-context';
import type { PrismaTx } from '@/lib/db-context';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { draftErpJournal } from '@/app-layer/usecases/erp/journals';
import { loadRegisterInTx, requireRegisterInTx } from '@/app-layer/usecases/erp/assets/register';
import { assertWithinSource, resolveAssetSource } from '@/app-layer/usecases/erp/assets/sources';
import { isResultAccount, readCloseScopeInTx, resultBeforeTaxInTx, type CloseScope } from '@/app-layer/usecases/erp/close/scope';
import { readForeignBalancesInTx, postedRemeasurementsInTx } from '@/app-layer/usecases/erp/close/foreign-balances';
import { readCloseReadingsInTx } from '@/app-layer/usecases/erp/close/items';
import { readCloseStepInTx } from '@/app-layer/usecases/erp/close/steps';
import { readExternalSourceInTx } from '@/app-layer/usecases/erp/close/sources/external';
import { readSubledgerInTx } from '@/app-layer/usecases/erp/close/sources/subledger';
import { readTrialBalance } from '@/app-layer/usecases/erp/close/sources/trial-balance';
import { readUnpostedInTx } from '@/app-layer/usecases/erp/close/sources/unposted';
import { readVatInTx } from '@/app-layer/usecases/erp/close/sources/vat';
import { readMappingsInTx } from '@/app-layer/usecases/erp/statements/source';

jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpread', { explicitT1: true });
const a = assetWorld(prisma, w);
const c = closeWorld(prisma, w);
let book: AssetBook;
let billId = '';
let assetId = '';

const read = async <T>(fn: (db: PrismaTx) => Promise<T>): Promise<T> => runInTenantContext(await a.as('reader'), fn);
const inMonth = <T>(periodCode: string, fn: (db: PrismaTx, scope: CloseScope) => Promise<T>) =>
    read(async (db) => fn(db, await readCloseScopeInTx(db, w.T1, book.bookId, periodCode)));

beforeAll(async () => {
    await w.setUp();
    book = await a.openAssetBook('READ', '200000621', ['2026-01', '2026-02']);
    await createErpAccount(await a.as('clerk'), book.bookId, { code: '503', label: 'Bank', nature: 'DEBIT', kind: 'POSTING', controlKind: 'BANK', effectiveFrom: '2026-01-01' });
    const bought = await a.bill(book, '2026-02-10', 100_000);
    billId = bought.id;
    assetId = (await a.approved(book, a.draftOf(book, billId, '2026-02-10', 60_000))).id;
    await (await c.companyOf(book.bookId)).post('2026-02-12', [closeLine('603', 'DEBIT', '50.00'), closeLine('503', 'CREDIT', '50.00')], 'BANK');
    await draftErpJournal(await a.as('clerk'), book.bookId, {
        commandId: a.cmd(), entryDate: '2026-02-20', lines: [{ accountCode: '603', side: 'DEBIT', amount: '1.00' }, { accountCode: '499', side: 'CREDIT', amount: '1.00' }],
    });
});

afterAll(async () => {
    await c.tearDown(a.tables());
    await prisma.$disconnect();
});

describe('a month with nothing in it', () => {
    it('proves its trial balance on zero and asks nothing of the outside systems', async () => {
        await inMonth('2026-01', async (db, scope) => {
            expect(scope.ledger).toEqual([]);
            expect(readTrialBalance(scope)).toMatchObject({ applies: true, agrees: true });
            for (const code of ['BANK', 'PAYROLL', 'INVENTORY'] as const) {
                expect(await readExternalSourceInTx(db, scope, code)).toMatchObject({ applies: false, figures: [], blockers: [] });
            }
            expect((await readSubledgerInTx(db, scope, 'PAYABLE')).applies).toBe(false);
            expect((await readUnpostedInTx(db, scope)).blockers).toEqual([]);
            expect(await readForeignBalancesInTx(db, scope)).toEqual([]);
            expect(await postedRemeasurementsInTx(db, scope)).toEqual([]);
        });
    });

    it('refuses a month the book does not have', async () => {
        await expect(inMonth('2027-01', async () => null)).rejects.toThrow('Period not found.');
    });
});

describe('a month that holds something', () => {
    it('balances, and says what the ledger holds beside each source', async () => {
        await inMonth('2026-02', async (db, scope) => {
            const trial = readTrialBalance(scope);
            expect(trial.agrees).toBe(true);
            expect(Number(trial.figures[0].ledgerMinor)).toBeGreaterThan(0);
            // The bill is owed: 1000.00 and its VAT, on both sides alike.
            const owed = await readSubledgerInTx(db, scope, 'PAYABLE');
            expect(owed).toMatchObject({ applies: true, agrees: true });
            expect(owed.figures).toEqual([expect.objectContaining({ accountCode: '401', ledgerMinor: '-120000', sourceMinor: '-120000' })]);
            expect((await readSubledgerInTx(db, scope, 'RECEIVABLE')).applies).toBe(false);
        });
    });

    it('holds the bank until its balance is stated from outside', async () => {
        await inMonth('2026-02', async (db, scope) => {
            const bank = await readExternalSourceInTx(db, scope, 'BANK');
            expect(bank).toMatchObject({ applies: true, agrees: false });
            expect(bank.blockers.map((b) => b.code)).toEqual(['IMPORT_MISSING']);
            expect((await readExternalSourceInTx(db, scope, 'INVENTORY')).applies).toBe(false);
        });
    });

    it('names the draft that could still change the month, and only in its month', async () => {
        await inMonth('2026-02', async (db, scope) => {
            expect((await readUnpostedInTx(db, scope)).blockers).toEqual([expect.objectContaining({ code: 'DRAFT_JOURNAL', ref: '2026-02-20' })]);
        });
    });

    it('asks a VAT-registered month for its return', async () => {
        await inMonth('2026-02', async (db, scope) => {
            const vat = await readVatInTx(db, scope);
            expect(vat).toMatchObject({ applies: true, agrees: false });
            expect(vat.blockers.map((b) => b.code)).toContain('VAT_RETURN_MISSING');
        });
    });

    it('reads the year\'s result, and the steps of a close with no adjustment', async () => {
        await inMonth('2026-02', async (db, scope) => {
            expect(isResultAccount('PL.C.1')).toBe(true);
            expect(isResultAccount('BS.A.1')).toBe(false);
            expect(isResultAccount(null)).toBe(false);
            const placed = scope.ledger.filter((l) => isResultAccount(l.statementLine)).reduce((n, l) => n + l.creditMinor - l.debitMinor, BigInt(0));
            expect(await resultBeforeTaxInTx(db, scope)).toBe(placed);
            expect(await readCloseStepInTx(db, scope, 'ACCRUALS')).toMatchObject({ applies: true, agrees: true });
            expect((await readCloseStepInTx(db, scope, 'FX_REMEASUREMENT')).applies).toBe(false);
        });
    });

    it('gives every line the watermark its own reader gives, and the same one twice', async () => {
        const all = await read((db) => readCloseReadingsInTx(db, w.T1, book.bookId, '2026-02'));
        const again = await read((db) => readCloseReadingsInTx(db, w.T1, book.bookId, '2026-02'));
        const alone = await inMonth('2026-02', (db, scope) => readSubledgerInTx(db, scope, 'PAYABLE'));
        expect(all.byCode.get('PAYABLES')?.watermark).toBe(alone.watermark);
        expect([...all.byCode].map(([code, r]) => [code, r.watermark])).toEqual([...again.byCode].map(([code, r]) => [code, r.watermark]));
    });
});

describe('the register and the purchases it draws on', () => {
    it('loads the approved asset with what was charged to it so far', async () => {
        const { assets, truncated } = await read((db) => loadRegisterInTx(db, w.T1, book.bookId, { throughPeriod: '2026-02' }));
        expect(truncated).toBe(false);
        expect(assets).toEqual([expect.objectContaining({ id: assetId, costMinor: 60_000, recognisedOn: '2026-02-10', disposedOn: null })]);
        expect(assets[0].components[0].charged).toEqual({ BOOK: 0, TAX: 0 });
        expect(await read((db) => requireRegisterInTx(db, w.T1, book.bookId, { throughPeriod: '2026-02', assetIds: ['another'] }))).toEqual([]);
    });

    it('takes no more from a bill than its net, counting what was capitalised already', async () => {
        const ctx = await a.as('clerk');
        const source = { kind: 'SUPPLIER_BILL' as const, billId, journalId: null, account: null };
        const resolved = await read((db) => resolveAssetSource(db, ctx, book.bookId, source));
        expect(resolved).toEqual({ account: '602', netMinor: 100_000, postedOn: '2026-02-10' });
        await read((db) => assertWithinSource(db, ctx, book.bookId, source, resolved, 40_000));
        expect(await reasonOf(read((db) => assertWithinSource(db, ctx, book.bookId, source, resolved, 40_001)))).toBe('ERP_ASSET_ABOVE_SOURCE');
        expect(await read((db) => resolveAssetSource(db, ctx, book.bookId, { kind: 'OPENING', billId: null, journalId: null, account: null }))).toBeNull();
    });

    it('starts with no account placed in the statements', async () => {
        expect((await read((db) => readMappingsInTx(db, w.T1, book.bookId))).size).toBe(0);
    });
});
