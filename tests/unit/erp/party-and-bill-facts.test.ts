/**
 * The two reads that put a name to a list's rows: what a set of books knows
 * of a party, and who a bill is from. Neither asks the database anything for
 * a page with no rows, and a page is read in one go, never row by row.
 */
import { withBillPartiesInTx } from '@/app-layer/usecases/erp/bill-parties';
import { withPartyFactsInTx } from '@/app-layer/usecases/erp/party-facts';
import type { PrismaTx } from '@/lib/db-context';
import { makeRequestContext } from '../../helpers/make-context';

const asTx = (db: Record<string, unknown>) => db as unknown as PrismaTx;
const bill = (id: string, supplierId: string) => ({ id, bookId: 'book', supplierId, status: 'CAPTURED', documentDay: null, vatMinor: null });

describe('a bill’s supplier', () => {
    it('asks for each supplier of the page once', async () => {
        const findMany = jest.fn().mockResolvedValue([{ id: 's1', supplierNumber: 1, legalName: 'Хостинг ООД', countryCode: 'BG', paymentTermsDays: 14 }]);
        const db = asTx({ erpSupplier: { findMany }, erpSelfChargeProtocol: { findMany: jest.fn().mockResolvedValue([]) } });
        const rows = await withBillPartiesInTx(db, 't1', [bill('b1', 's1'), bill('b2', 's1'), bill('b3', 'gone')]);
        expect(findMany).toHaveBeenCalledTimes(1);
        expect(rows.map((r) => [r.id, r.supplier?.legalName ?? null, r.needsProtocol])).toEqual([
            ['b1', 'Хостинг ООД', false], ['b2', 'Хостинг ООД', false], ['b3', null, false],
        ]);
    });

    it('reads nothing for an empty page', async () => {
        expect(await withBillPartiesInTx(asTx({}), 't1', [])).toEqual([]);
    });
});

describe('a party’s facts', () => {
    it('are left out, and nothing is read, when no book is named', async () => {
        const rows = [{ id: 'c1', countryCode: 'BG' }];
        expect(await withPartyFactsInTx(asTx({}), makeRequestContext('OWNER'), 'CUSTOMER', undefined, rows)).toEqual(rows);
    });
});
