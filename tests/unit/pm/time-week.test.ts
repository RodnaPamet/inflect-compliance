/**
 * The week of the PM module's time (Islestone module A19c; Islestone's
 * `tests/unit/time/week-and-timer.test.ts`, same licensor; its owner decision
 * 268): Monday to Sunday, date-only, the same under five process time zones,
 * and a property against a reference walk.
 */
import fc from 'fast-check';

import { CreateTimeEntrySchema, TimeWeekQuerySchema, UpdateTimeEntrySchema } from '@/app-layer/schemas/pm/time-entry.schemas';
import { addDays, dateKeyOf, dateOnlyValue, weekDays, weekStartOf } from '@/lib/pm/time/week';

const ZONES = ['UTC', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Europe/Sofia', 'America/St_Johns'];
const dateArb = fc.integer({ min: 0, max: 365 * 200 }).map((n) => new Date(Date.UTC(1950, 0, 1) + n * 86_400_000).toISOString().slice(0, 10));

describe('the week', () => {
    it('starts on Monday and holds seven dates', () => {
        expect(weekStartOf('2026-11-27')).toBe('2026-11-23');
        expect(weekStartOf('2026-11-23')).toBe('2026-11-23');
        expect(weekStartOf('2026-11-29')).toBe('2026-11-23');
        expect(weekStartOf('2027-01-01')).toBe('2026-12-28');
        expect(weekDays('2026-11-23')).toEqual(['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29']);
    });

    it('is the same in every process time zone', () => {
        const saved = process.env.TZ;
        const samples = fc.sample(dateArb, 200);
        try {
            const answers = ZONES.map((zone) => {
                process.env.TZ = zone;
                return samples.map((d) => `${weekStartOf(d)}|${addDays(d, 9)}|${dateKeyOf(dateOnlyValue(d))}`).join(',');
            });
            for (const a of answers) expect(a).toBe(answers[0]);
        } finally {
            if (saved === undefined) delete process.env.TZ;
            else process.env.TZ = saved;
        }
    });

    it('equals a reference walk back to the previous Monday', () => {
        fc.assert(
            fc.property(dateArb, (d) => {
                let back = d;
                while (dateOnlyValue(back).getUTCDay() !== 1) back = addDays(back, -1);
                return weekStartOf(d) === back && weekDays(back).includes(d) && dateKeyOf(dateOnlyValue(d)) === d;
            }),
        );
    });
});

describe('what a request may say', () => {
    const entry = { workItemId: 'w1', workDate: '2026-11-27', minutes: 1 };

    it('takes whole minutes from 1 to 1,440 on a real date, and nothing it does not know', () => {
        for (const minutes of [1, 37, 1_440]) expect(CreateTimeEntrySchema.safeParse({ ...entry, minutes }).success).toBe(true);
        for (const minutes of [0, -5, 1_441, 1.5, '30']) expect(CreateTimeEntrySchema.safeParse({ ...entry, minutes }).success).toBe(false);
        expect(CreateTimeEntrySchema.safeParse({ ...entry, workDate: '2026-02-30' }).success).toBe(false);
        expect(CreateTimeEntrySchema.safeParse({ ...entry, userId: 'someone else' }).success).toBe(false);
        expect(CreateTimeEntrySchema.safeParse({ ...entry, description: 'x'.repeat(2_001) }).success).toBe(false);
    });

    it('a change names at least one field, and a week is a date', () => {
        expect(UpdateTimeEntrySchema.safeParse({}).success).toBe(false);
        expect(UpdateTimeEntrySchema.safeParse({ description: null }).success).toBe(true);
        expect(TimeWeekQuerySchema.safeParse({ week: '2026-W48' }).success).toBe(false);
    });
});
