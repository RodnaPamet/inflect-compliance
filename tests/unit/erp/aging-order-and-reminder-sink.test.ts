/**
 * The order of the aging report, and the test sink reminders go to: the same
 * reminder twice is one message, and both attempts are counted.
 */
import { agingRows } from '@/lib/erp/open-items';
import { deliverToTestSink, ERP_REMINDER_DELIVERY_ACTIVE, testSinkAttempts, testSinkMessages, type ErpReminderMessage } from '@/lib/erp/reminder-sink';

describe('the aging report', () => {
    it('is ordered by counterparty and then by currency, whatever order the items come in', () => {
        const item = (counterpartyId: string, currency: string) => ({ counterpartyId, currency, owedMinor: 100, disputedMinor: 0, bucketDay: '2026-05-01' });
        const items = [item('b', 'USD'), item('a', 'USD'), item('c', 'EUR'), item('b', 'EUR'), item('a', 'EUR')];
        const ordered = ['a EUR', 'a USD', 'b EUR', 'b USD', 'c EUR'];
        for (const given of [items, [...items].reverse()]) {
            expect(agingRows(given, '2026-05-15').map((r) => `${r.counterpartyId} ${r.currency}`)).toEqual(ordered);
        }
    });
});

describe('the reminder sink', () => {
    const reminder = (reminderId: string, over: Partial<ErpReminderMessage> = {}): ErpReminderMessage => ({
        reminderId, tenantId: 't1', customerId: 'c1', stage: 'FIRST', dueDay: '2026-05-01', outstandingMinor: 48000, currency: 'EUR', documentRef: null,
        lateInterestMinor: null, collectionCostMinor: null, reviewHash: null, ...over,
    });

    it('is the only destination: real delivery is off', () => {
        expect(ERP_REMINDER_DELIVERY_ACTIVE).toBe(false);
    });

    it('keeps a reminder delivered twice as the first message, and counts both attempts', () => {
        expect(testSinkAttempts('r1')).toBe(0);
        expect(deliverToTestSink(reminder('r1'))).toBe('test-sink:r1');
        expect(deliverToTestSink(reminder('r1', { outstandingMinor: 1 }))).toBe('test-sink:r1');
        deliverToTestSink(reminder('r2'));
        expect(testSinkMessages().map((m) => [m.reminderId, m.outstandingMinor])).toEqual([['r1', 48000], ['r2', 48000]]);
        expect([testSinkAttempts('r1'), testSinkAttempts('r2'), testSinkAttempts('never sent')]).toEqual([2, 1, 0]);
    });

    it('holds what was sent, not what the sender changed afterwards', () => {
        const sent = reminder('r3');
        deliverToTestSink(sent);
        sent.outstandingMinor = 1;
        expect(testSinkMessages().find((m) => m.reminderId === 'r3')?.outstandingMinor).toBe(48000);
    });
});
