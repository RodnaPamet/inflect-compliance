/**
 * P16.3b — the pure rules of keeping open items: what is open, what is owed,
 * the aging column, the disputed part and the reminder stage.
 */
import {
    agingBucket, agingRows, daysBetween, disputedPart, openSignedMinor, owedMinor, reminderStageFor, reminderWithdrawalReason,
} from '@/lib/erp/open-items';

describe('open amounts', () => {
    test('allocation reduces either side toward zero, never past it', () => {
        expect(openSignedMinor(48000, 12000)).toBe(36000);
        expect(openSignedMinor(-12000, 12000)).toBe(0);
        expect(openSignedMinor(-12000, 5000)).toBe(-7000);
        expect(openSignedMinor(48000, 99999)).toBe(0);
        expect(openSignedMinor(48000, -5)).toBe(48000);
    });

    test('owed is the customer debit or the supplier credit', () => {
        expect(owedMinor('CUSTOMER', 36000)).toBe(36000);
        expect(owedMinor('SUPPLIER', -12000)).toBe(12000);
        expect(owedMinor('CUSTOMER', -7000)).toBe(-7000);
    });

    test('the disputed part is never more than is owed', () => {
        expect(disputedPart(36000, 10000)).toBe(10000);
        expect(disputedPart(5000, 10000)).toBe(5000);
        expect(disputedPart(-5000, 10000)).toBe(0);
        expect(disputedPart(5000, 0)).toBe(0);
    });
});

describe('days and stages', () => {
    test('days across a month end and a leap day', () => {
        expect(daysBetween('2026-04-30', '2026-05-02')).toBe(2);
        expect(daysBetween('2028-02-28', '2028-03-01')).toBe(2);
        expect(daysBetween('2026-05-02', '2026-04-30')).toBe(-2);
    });

    test.each([
        ['2026-04-26', null], ['2026-04-27', 'DUE_SOON'], ['2026-04-30', 'DUE_SOON'], ['2026-05-01', 'OVERDUE'],
        ['2026-05-29', 'OVERDUE'], ['2026-05-30', 'OVERDUE_30'],
    ])('a reminder on %s for a bill due 2026-04-30 is %s', (asOf, stage) => {
        expect(reminderStageFor('2026-04-30', asOf)).toBe(stage);
    });

    test.each([
        [100, '2026-04-30', 'NOT_DUE'], [100, '2026-05-01', 'DAYS_1_30'], [100, '2026-05-30', 'DAYS_1_30'],
        [100, '2026-05-31', 'DAYS_31_60'], [100, '2026-06-30', 'DAYS_61_90'], [100, '2026-07-30', 'OVER_90'],
        [-100, '2026-01-01', 'UNAPPLIED_CREDIT'],
    ])('owed %d on %s ages as %s', (owed, asOf, bucket) => {
        expect(agingBucket(owed, '2026-04-30', asOf)).toBe(bucket);
    });
});

describe('aging rows', () => {
    test('per counterparty and currency, disputed apart, the columns add to the total', () => {
        const rows = agingRows([
            { counterpartyId: 'b', currency: 'EUR', owedMinor: 48000, disputedMinor: 10000, bucketDay: '2026-04-30' },
            { counterpartyId: 'b', currency: 'EUR', owedMinor: -12000, disputedMinor: 0, bucketDay: '2026-03-05' },
            { counterpartyId: 'b', currency: 'USD', owedMinor: 500, disputedMinor: 0, bucketDay: '2026-01-01' },
            { counterpartyId: 'a', currency: 'EUR', owedMinor: 0, disputedMinor: 0, bucketDay: '2026-01-01' },
        ], '2026-05-15');
        expect(rows.map((r) => [r.counterpartyId, r.currency])).toEqual([['b', 'EUR'], ['b', 'USD']]);
        expect(rows[0]).toMatchObject({ disputedMinor: 10000, totalMinor: 36000 });
        expect(rows[0].buckets).toMatchObject({ DAYS_1_30: 38000, UNAPPLIED_CREDIT: -12000, NOT_DUE: 0 });
        for (const r of rows) {
            expect(Object.values(r.buckets).reduce((s, v) => s + v, 0) + r.disputedMinor).toBe(r.totalMinor);
        }
        expect(rows[1].buckets.OVER_90).toBe(500);
    });
});

describe('a queued reminder, read again when it is delivered (P16.H)', () => {
    test('is delivered only while the item still owes exactly what it states and is not disputed', () => {
        expect(reminderWithdrawalReason(48000, { owedMinor: 48000, disputed: false })).toBeNull();
        expect(reminderWithdrawalReason(48000, null)).toBe('SETTLED');
        expect(reminderWithdrawalReason(48000, { owedMinor: 0, disputed: false })).toBe('SETTLED');
        expect(reminderWithdrawalReason(48000, { owedMinor: -100, disputed: false })).toBe('SETTLED');
        expect(reminderWithdrawalReason(48000, { owedMinor: 0, disputed: true })).toBe('SETTLED');
        expect(reminderWithdrawalReason(48000, { owedMinor: 48000, disputed: true })).toBe('DISPUTED');
        expect(reminderWithdrawalReason(48000, { owedMinor: 36000, disputed: false })).toBe('AMOUNT_CHANGED');
        expect(reminderWithdrawalReason(36000, { owedMinor: 48000, disputed: false })).toBe('AMOUNT_CHANGED');
    });
});
