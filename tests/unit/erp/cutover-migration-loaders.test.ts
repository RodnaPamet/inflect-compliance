/**
 * What each kind of migrated row becomes, and why one is held (Inflect Business
 * P27.1): the euro of a figure, the hash of pay, a refusal turned into a code,
 * and a step taken out of order.
 */
const mockDb: Record<string, Record<string, jest.Mock>> = {};
jest.mock('@/lib/db-context', () => ({ ...jest.requireActual('@/lib/db-context'), runInTenantContext: (_ctx: unknown, run: (db: unknown) => unknown) => run(mockDb) }));

import type { PrismaTx } from '@/lib/db-context';
import { assetCommandId, euroComponent } from '@/app-layer/usecases/erp/cutover/migration-kinds/assets';
import { cutoffCurrency, cutoffMinor, loadHistory, readCutoffsInTx } from '@/app-layer/usecases/erp/cutover/migration-kinds/history';
import { itemPriceText } from '@/app-layer/usecases/erp/cutover/migration-kinds/masters';
import { loadOpening } from '@/app-layer/usecases/erp/cutover/migration-kinds/opening';
import { payrollHistoryHash, payrollHistoryOf } from '@/app-layer/usecases/erp/cutover/migration-kinds/people';
import { layersByAccount, stateStockCosts, stockCommandPrefix, stockKey } from '@/app-layer/usecases/erp/cutover/migration-kinds/stock';
import { readReadingInTx } from '@/app-layer/usecases/erp/cutover/migration-reading';
import {
    heldFor, loadedAs, migrationHash, packStatusRefusal, readPack, refusalCode, rowHashOf, settingsOf, toEuroFrom, type PackRow, type StagedRow,
} from '@/app-layer/usecases/erp/cutover/migration-support';
import { MIGRATION_KINDS, type BankCutoffContent, type ItemContent, type PayrollContent } from '@/lib/erp/cutover/migration';
import { ConflictError } from '@/lib/errors/types';
import { makeRequestContext } from '../../helpers/make-context';

const ctx = makeRequestContext('OWNER');
const PACK = { id: 'pack00000000000000000001', packNo: 1, bookId: 'book1', packStatus: 'SIGNED', sourceCurrency: 'BGN', manifestJson: null } as unknown as PackRow;
const reason = (err: unknown) => (err as { details?: { reason?: string } }).details?.reason;
const refused = async (run: () => Promise<unknown>) => run().then(() => 'allowed', reason);
const row = (content: unknown, id = 'r1') => ({ id, version: 1, lineNo: 1, sourceId: 'S1', content }) as unknown as StagedRow;

beforeEach(() => { for (const k of Object.keys(mockDb)) delete mockDb[k]; });

describe('a figure in euro', () => {
    it('converts lev at the fixed rate and leaves euro alone', () => {
        expect(toEuroFrom('BGN')(BigInt(195583))).toBe(BigInt(100000));
        expect(toEuroFrom('EUR')(BigInt(195583))).toBe(BigInt(195583));
        expect(itemPriceText({ sourceCurrency: 'BGN' }, { listPrice: '19.56' } as ItemContent)).toBe('10.00');
        expect(itemPriceText({ sourceCurrency: 'EUR' }, { listPrice: '19.56' } as ItemContent)).toBe('19.56');
    });

    it('gives a fully written-down component no residual value above what is left', () => {
        // 1.00 lev is 0.51 euro and each half of it 0.26, which is a cent too much.
        const c = euroComponent('BGN', { label: 'x', cost: '1.00', lifeMonths: 12, residual: '0.50', priorBook: '0.50' });
        expect([c.cost, c.priorBook, c.residual]).toEqual([BigInt(51), BigInt(26), BigInt(25)]);
        expect(euroComponent('EUR', { label: 'x', cost: '100.00', lifeMonths: 12, priorBook: '40.00' })).toEqual({ cost: BigInt(10000), priorBook: BigInt(4000), priorTax: BigInt(0), residual: BigInt(0) });
        expect(assetCommandId('r1')).not.toBe(assetCommandId('r2'));
    });

    it('reads a lev account’s closing balance as the euro account it is since 2026', () => {
        const lev = { currency: 'BGN', statementBalance: '195.58' } as BankCutoffContent;
        expect([cutoffCurrency(lev), cutoffMinor(lev)]).toEqual(['EUR', BigInt(10000)]);
        const usd = { currency: 'USD', statementBalance: '195.58' } as BankCutoffContent;
        expect([cutoffCurrency(usd), cutoffMinor(usd)]).toEqual(['USD', BigInt(19558)]);
    });

    it('adds up the stock on each account', () => {
        const layer = (accountCode: string, layerValue: string) => row({ accountCode, layerValue }) as StagedRow<'STOCK_LAYERS'>;
        expect([...layersByAccount({ ...PACK, sourceCurrency: 'EUR' }, [layer('304', '10.00'), layer('302', '1.00'), layer('304', '0.50')])]).toEqual([['304', BigInt(1050)], ['302', BigInt(100)]]);
        expect(stockKey('w', 'i')).not.toBe(stockKey('i', 'w'));
        expect(stockCommandPrefix('a')).not.toBe(stockCommandPrefix('b'));
    });
});

describe('hashes', () => {
    const month = { employmentId: 'e1', periodCode: '2026-01', historyFigures: '{}' };
    it('keep the former payroll month beside its euro, and tell two months apart', () => {
        const content: PayrollContent = { employmentNumber: '1', periodCode: '2026-01', gross: '1955.83', insurableIncome: '1955.83', employeeInsurance: '0.00', taxableIncome: '0.00', incomeTax: '0.00', netPay: '1955.83', employerInsurance: '0.00' };
        const kept = payrollHistoryOf('BGN', content);
        expect([kept.source.gross, kept.euro.gross]).toEqual(['1955.83', '1000.00']);
        expect(payrollHistoryHash(month)).not.toBe(payrollHistoryHash({ ...month, periodCode: '2026-02' }));
    });

    it('key the hash of pay, so a guess at the figure cannot be checked', () => {
        const value = { gross: '1000.00' };
        expect(migrationHash('PAYROLL_YTD', value)).not.toBe(migrationHash('CUSTOMERS', value));
        const line = { lineNo: 1, sourceId: 'S1', content: value };
        expect(rowHashOf('CUSTOMERS', line)).not.toBe(rowHashOf('CUSTOMERS', { ...line, lineNo: 2 }));
        expect(rowHashOf('CUSTOMERS', line)).not.toBe(rowHashOf('SUPPLIERS', line));
    });
});

describe('what becomes of a row', () => {
    it('is held under the code of the refusal, and an accident is never a code', () => {
        expect(refusalCode(new ConflictError('No.', { reason: 'ERP_SKU_TAKEN' }))).toBe('ERP_SKU_TAKEN');
        expect(refusalCode(new ConflictError('No.'))).toBe('ERP_MIGRATION_ROW_REFUSED');
        const accident = new Error('connection lost');
        expect(() => refusalCode(accident)).toThrow(accident);
        expect(heldFor(row({}), 'X')).toMatchObject({ to: 'HELD', code: 'X' });
    });

    it('is only evidence when it is a former journal line', async () => {
        const rows = [row({}, 'a'), row({}, 'b')] as StagedRow<'JOURNAL_LINES'>[];
        expect(await loadHistory(ctx, { pack: PACK, part: {} as never, rows })).toEqual(rows.map((r) => loadedAs(r, null, null)));
    });

    it('is held when ERP has no such bank account', async () => {
        const none = { findMany: jest.fn(async (_args: unknown) => []) };
        const db = { erpBankAccount: none, erpAccount: none, erpBankStatement: none } as unknown as PrismaTx;
        const cutoff = row({ identifierKind: 'LOCAL', identifier: 'A1', accountCode: '503', currency: 'EUR', statementBalance: '1.00', statementDay: '2026-12-31' }) as StagedRow<'BANK_CUTOFFS'>;
        expect((await readCutoffsInTx(db, ctx, 'book1', [cutoff])).get('r1')).toEqual({ bankAccountId: null, code: 'ERP_MIGRATION_BANK_ACCOUNT_MISSING', firstOpening: null });
    });
});

describe('a step out of order', () => {
    const pack = (over: Partial<PackRow>) => { mockDb.erpMigrationPack = { findFirst: jest.fn(async (_args: unknown) => ({ ...PACK, ...over })) }; };
    const parts = (...found: unknown[]) => { mockDb.erpJournal = { findFirst: jest.fn(async (_args: unknown) => null) }; mockDb.erpMigrationPart = { findFirst: jest.fn(async (_args: unknown) => found.shift() ?? null), findMany: jest.fn(async (_args: unknown) => []) }; };

    it('names the status a pack is not in', () => {
        expect(reason(packStatusRefusal(PACK, 'STAGING'))).toBe('ERP_MIGRATION_NOT_STAGING');
        expect(reason(packStatusRefusal(PACK, 'SIGNED'))).toBe('ERP_MIGRATION_NOT_SIGNED');
    });

    it('refuses an opening from a pack nobody signed, and an id that is no record', async () => {
        pack({ packStatus: 'STAGING' });
        expect(await refused(() => loadOpening(ctx, PACK.id))).toBe('ERP_MIGRATION_NOT_SIGNED');
        await expect(readPack(mockDb as unknown as PrismaTx, ctx, 'x'.repeat(65))).rejects.toMatchObject({ status: 404 });
    });

    it('gives stock its cost only once the stock and the opening are in ERP', async () => {
        pack({});
        parts({ id: 'p1', partStatus: 'LOADING' });
        expect(await refused(() => stateStockCosts(ctx, PACK.id))).toBe('ERP_MIGRATION_STOCK_WAITS');
        parts({ id: 'p1', partStatus: 'LOADED' }, { partStatus: 'LOADED' });
        expect(await refused(() => stateStockCosts(ctx, PACK.id))).toBe('ERP_MIGRATION_OPENING_NOT_POSTED');
        parts({ id: 'p1', partStatus: 'APPROVED' });
        expect(await stateStockCosts(ctx, PACK.id)).toEqual({ prepared: 0 });
    });

    it('says NONE for every kind nobody brought, never that it matches', async () => {
        parts();
        const reading = await readReadingInTx(mockDb as unknown as PrismaTx, ctx, PACK, []);
        expect(reading.map((r) => [r.rowKind, r.state])).toEqual(MIGRATION_KINDS.map((k) => [k, 'NONE']));
    });

    it('reads the two accounts a manifest names, or none', () => {
        expect(settingsOf(PACK)).toEqual({ roundingAccountCode: null, stockCounterAccountCode: null });
        expect(settingsOf({ manifestJson: { roundingAccountCode: '709' } })).toEqual({ roundingAccountCode: '709', stockCounterAccountCode: null });
    });
});
