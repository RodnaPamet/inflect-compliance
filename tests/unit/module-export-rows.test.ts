/**
 * How a module's owner export writes a stored row (`src/lib/modules/export-rows.ts`): as text
 * that another program reads back without loss.
 */
import { Prisma } from '@prisma/client';

import { rowWriter } from '@/lib/modules/export-rows';

const DAY = new Date('2026-07-31T00:00:00.000Z');
const write = rowWriter({ dateOnly: new Set(['payOn', 'validFrom']), instants: new Set(['authorities.validFrom']), documents: new Set(['payslipFigures']) });

describe('rowWriter', () => {
    it('writes an instant whole and a date without a time as a day', () => {
        expect(write({ createdAt: DAY, payOn: DAY })).toEqual({ createdAt: '2026-07-31T00:00:00.000Z', payOn: '2026-07-31' });
    });

    it('tells a column that is a day in one record and an instant in another by where it stands', () => {
        expect(write({ validFrom: DAY, rates: [{ validFrom: DAY }], authorities: [{ validFrom: DAY }] })).toEqual({
            validFrom: '2026-07-31',
            rates: [{ validFrom: '2026-07-31' }],
            authorities: [{ validFrom: '2026-07-31T00:00:00.000Z' }],
        });
    });

    it('writes a decimal and a big whole number as text, and leaves other values as they are', () => {
        const row = { price: new Prisma.Decimal('0.1000'), bytes: BigInt('9007199254740993'), count: 3, open: false, note: null, tags: ['a', 'b'] };
        expect(write(row)).toEqual({ price: '0.1', bytes: '9007199254740993', count: 3, open: false, note: null, tags: ['a', 'b'] });
    });

    it('writes a document stored as text as that document, and text that is none as text', () => {
        expect(write({ payslipFigures: '{"net":"1435.56"}', rulesJson: '[1]', memo: '{"kept":"as typed"}' })).toEqual({
            payslipFigures: { net: '1435.56' },
            rulesJson: [1],
            memo: '{"kept":"as typed"}',
        });
        expect(write({ payslipFigures: 'cut off {' })).toEqual({ payslipFigures: 'cut off {' });
    });

    it('leaves a document’s own keys alone', () => {
        expect(write({ detailsJson: { payOn: '2026-07-31T10:00:00Z', n: 1 } })).toEqual({ detailsJson: { payOn: '2026-07-31T10:00:00Z', n: 1 } });
    });
});
