/** A costing read is whole or refused, and a stored value is read in the shape it was written in (Inflect Business P26). */
import { accountTotalsOf } from '@/app-layer/usecases/erp/costing/batches';
import { progressOf } from '@/app-layer/usecases/erp/costing/exports-records';
import { readWhole } from '@/app-layer/usecases/erp/costing/stored-reads';

const FAULT = /not in the shape it was written in/;

describe('a bounded read', () => {
    it('gives every row up to its limit and refuses one past it', () => {
        expect(readWhole([1, 2], 2)).toEqual([1, 2]);
        expect(() => readWhole([1, 2, 3], 2)).toThrow(expect.objectContaining({ status: 409, details: { reason: 'ERP_COST_TOO_MANY_ROWS', max: 2 } }));
    });
});

describe('a stored value', () => {
    it('is a batch only as account sums in whole cents', () => {
        const totals = [{ accountCode: '304', amountMinor: 1200 }, { accountCode: '702', amountMinor: -1200 }];
        expect(accountTotalsOf(totals)).toEqual(totals);
        for (const other of [null, {}, [{ accountCode: '304' }], [{ accountCode: '304', amountMinor: 1.5 }]]) expect(() => accountTotalsOf(other)).toThrow(FAULT);
    });

    it('is a build\'s progress only whole', () => {
        expect(() => progressOf({ progressJson: {} })).toThrow(FAULT);
        expect(() => progressOf({ progressJson: null })).toThrow(FAULT);
    });
});
