/** P27: who is told of an effect nobody confirmed, and which comes first. */
import { UNSETTLED_EFFECT_KINDS, byUrgency, lostEffectAccess, visibleEffects, type UnsettledEffect } from '@/lib/erp/cutover/unsettled';

const effect = (over: Partial<UnsettledEffect>): UnsettledEffect => ({
    kind: 'FILING_ATTEMPT', id: 'a', bookId: 'b', state: 'UNKNOWN', since: '2026-06-01T00:00:00.000Z', dueOn: null, overdue: false,
    ownerUserId: null, subjectId: 's', access: 'BOOKS', ...over,
});

describe('unconfirmed effects', () => {
    it('puts the overdue first, then the nearest day, then the oldest, and no day last', () => {
        const rows = [
            effect({ id: 'none' }),
            effect({ id: 'later', dueOn: '2026-07-01' }),
            effect({ id: 'sooner', dueOn: '2026-06-20' }),
            effect({ id: 'sooner-older', dueOn: '2026-06-20', since: '2026-05-01T00:00:00.000Z' }),
            effect({ id: 'late', dueOn: '2026-05-31', overdue: true }),
        ];
        expect([...rows].sort(byUrgency).map((r) => r.id)).toEqual(['late', 'sooner-older', 'sooner', 'later', 'none']);
    });

    it('says one number for what the reader may not see, whatever it is about', () => {
        const rows = [
            effect({ id: 'filing' }),
            effect({ id: 'payment', kind: 'PAYMENT_LINE', access: 'TREASURY' }),
            effect({ id: 'pay', kind: 'DECLARATION_ATTEMPT', access: 'PAYROLL', overdue: true }),
            effect({ id: 'ill', kind: 'NOI_PAPER', access: 'MEDICAL' }),
        ];
        const seen = (may: { TREASURY: boolean; PAYROLL: boolean; MEDICAL: boolean }) => {
            const v = visibleEffects(rows, may);
            return { ids: v.effects.map((e) => e.id), withheld: v.withheld };
        };
        expect(seen({ TREASURY: false, PAYROLL: false, MEDICAL: false })).toEqual({ ids: ['filing'], withheld: { count: 3, overdue: 1 } });
        expect(seen({ TREASURY: true, PAYROLL: true, MEDICAL: false })).toEqual({ ids: ['filing', 'payment', 'pay'], withheld: { count: 1, overdue: 0 } });
        expect(seen({ TREASURY: true, PAYROLL: true, MEDICAL: true }).withheld).toEqual({ count: 0, overdue: 0 });
    });

    it('reads a lost effect of an unknown kind as payroll', () => {
        expect(['SALES_DOCUMENT', 'FILING', 'PAYMENT_BATCH', 'DECLARATION', 'REGISTER_RECORD', 'NEW_KIND'].map(lostEffectAccess))
            .toEqual(['BOOKS', 'BOOKS', 'TREASURY', 'PAYROLL', 'PAYROLL', 'PAYROLL']);
    });

    it('names each kind once', () => {
        expect(new Set(UNSETTLED_EFFECT_KINDS).size).toBe(UNSETTLED_EFFECT_KINDS.length);
    });
});
