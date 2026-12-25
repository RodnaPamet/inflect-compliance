/**
 * The month close reads whole populations or refuses: a read cut at its limit
 * would be a total over part of the books. The limits are far above what a test
 * database holds, so the answers here are given by hand.
 */
import type { PrismaTx } from '@/lib/db-context';
import { readForeignBalancesInTx } from '@/app-layer/usecases/erp/close/foreign-balances';
import { readCloseScopeInTx, type CloseScope } from '@/app-layer/usecases/erp/close/scope';

interface Sum { accountId?: string; lineCurrency?: string; _sum: { amountMinor?: number | null; debitMinor: number | null; creditMinor: number | null } }

const month = { id: 'period-1', startsOn: new Date('2026-01-01T00:00:00Z'), endsOn: new Date('2026-01-31T00:00:00Z'), currency: 'EUR' };
const scope: CloseScope = { tenantId: 't-1', bookId: 'b-1', periodId: month.id, periodCode: '2026-01', startsOn: month.startsOn, endsOn: month.endsOn, endDay: '2026-01-31', currency: 'EUR', ledger: [] };
const details = (p: Promise<unknown>) => p.then(() => 'resolved', (e: { details?: unknown }) => e.details);

/** A book that answers with these currencies, these totals per account and these accounts. */
const bookDb = (currencies: string[], sums: Sum[], codes: Record<string, string>) => ({
    erpFiscalPeriod: { findFirst: async () => month },
    erpJournal: { groupBy: async () => currencies.map((currency) => ({ currency })) },
    erpJournalLine: { groupBy: async () => sums },
    erpAccount: { findMany: async () => Object.entries(codes).map(([id, code]) => ({ id, code, controlKind: 'NONE', statementLine: 'BS.B.IV.1' })) },
}) as unknown as PrismaTx;

const accounts = (count: number): Sum[] => Array.from({ length: count }, (_, i) => ({ accountId: `a-${i}`, _sum: { debitMinor: 1, creditMinor: 0 } }));

describe('the ledger of a month', () => {
    it('refuses one account more than it reads, naming the limit', async () => {
        expect(await details(readCloseScopeInTx(bookDb(['EUR'], accounts(2001), {}), 't-1', 'b-1', '2026-01'))).toEqual({ reason: 'ERP_CLOSE_TOO_LARGE', max: 2000 });
    });

    it('reads exactly the limit', async () => {
        const read = await readCloseScopeInTx(bookDb(['EUR'], accounts(2000), {}), 't-1', 'b-1', '2026-01');
        expect(read.ledger).toHaveLength(2000);
    });

    it('is in one order, by currency and then by account code, however the database answers', async () => {
        const sums: Sum[] = [{ accountId: 'x', _sum: { debitMinor: 700, creditMinor: null } }, { accountId: 'y', _sum: { debitMinor: null, creditMinor: 700 } }];
        const orderOf = async (currencies: string[], given: Sum[]) =>
            (await readCloseScopeInTx(bookDb(currencies, given, { x: '702', y: '501' }), 't-1', 'b-1', '2026-01')).ledger.map((l) => [l.currency, l.accountCode, String(l.debitMinor), String(l.creditMinor)]);
        const expected = [['BGN', '501', '0', '700'], ['BGN', '702', '700', '0'], ['EUR', '501', '0', '700'], ['EUR', '702', '700', '0']];
        expect(await orderOf(['BGN', 'EUR'], sums)).toEqual(expected);
        expect(await orderOf(['EUR', 'BGN'], [...sums].reverse())).toEqual(expected);
    });
});

describe('the open foreign items of a month', () => {
    const item = { signedMinor: '90', spentMinor: '0', amountMinor: '100', lineCurrency: 'USD', controlKind: 'RECEIVABLE' };
    const itemsDb = (count: number, banks: Sum[] = []) => ({ $queryRaw: async () => Array.from({ length: count }, () => item), erpJournalLine: { groupBy: async () => banks } }) as unknown as PrismaTx;

    it('refuses one item more than it reads, naming the limit', async () => {
        expect(await details(readForeignBalancesInTx(itemsDb(5001), scope))).toEqual({ reason: 'ERP_CLOSE_TOO_LARGE', max: 5000 });
    });

    it('adds up exactly the limit', async () => {
        expect(await readForeignBalancesInTx(itemsDb(5000), scope)).toEqual([{ balanceKind: 'RECEIVABLE', currency: 'USD', foreignMinor: '500000', carryingMinor: '450000' }]);
    });

    it('lists no balance for a currency whose bank lines add up to nothing', async () => {
        const nothing: Sum = { lineCurrency: 'CHF', _sum: { amountMinor: null, debitMinor: null, creditMinor: null } };
        expect(await readForeignBalancesInTx(itemsDb(0, [nothing]), scope)).toEqual([]);
    });
});
