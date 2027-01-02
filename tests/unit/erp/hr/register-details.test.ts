/** What a person types for the register's file (Inflect Business P32.2): kept from the last record, and refused by field. */
import { registerDetailsOf } from '@/app-layer/usecases/erp/hr/register-details';
import { registerFactDeadline } from '@/lib/erp/hr/deadlines';
import { NO_REGISTER_DETAILS, type RegisterDetails } from '@/lib/erp/hr/register-record';
import type { RegisterDetailsInput } from '@/lib/erp/hr/wire';

const about = {
    eventKind: 'TERMINATION' as const, ground: 'MUTUAL_AGREEMENT' as const, correcting: false, statutoryName: 'Иван Петров Георгиев', today: '2026-10-20', before: null as RegisterDetails | null,
};
const end = { reasonCode: '002', usedLeaveDays: 5, serviceTime: '000108', otherTime: null, compensation222On: null, compensation106On: null };
const before: RegisterDetails = { ...NO_REGISTER_DETAILS, garnishment: true, end };
function fieldOf(input: RegisterDetailsInput, over: Partial<typeof about> = {}): string | undefined {
    try {
        registerDetailsOf(input, { ...about, ...over });
    } catch (err) {
        return (err as { details?: { field?: string } }).details?.field;
    }
    return undefined;
}

it('keeps what the last record said, changes what is typed again and clears what is set to nothing', () => {
    expect(registerDetailsOf({}, { ...about, before })).toEqual(before);
    expect(registerDetailsOf({ garnishment: null, end: { usedLeaveDays: 6 } }, { ...about, before })).toEqual({ ...before, garnishment: null, end: { ...end, usedLeaveDays: 6 } });
    // A name that was divided and then changed is divided again by a person.
    const renamed = { ...before, names: { first: 'Ана', middle: null, family: 'Петрова' } };
    expect(registerDetailsOf({}, { ...about, before: renamed }).names).toBeNull();
});

it('refuses each wrong part by its field', () => {
    expect(fieldOf({ end }, { eventKind: 'HIRE' as never })).toBe('end');
    expect(fieldOf({ end: { ...end, reasonCode: '099' } })).toBe('reasonCode');
    expect(fieldOf({ end: { ...end, reasonCode: '014' } })).toBe('reasonCode');
    expect(fieldOf({ end: { ...end, usedLeaveDays: -1 } })).toBe('usedLeaveDays');
    expect(fieldOf({ end: { ...end, serviceTime: '001300' } })).toBe('serviceTime');
    expect(fieldOf({ end: { ...end, compensation222On: '2026-02-30' } })).toBe('compensation222On');
});

it('takes something that happened since only on a correcting record, on its own day', () => {
    const paid = { kind: 'COMPENSATION_PAID', on: '2026-10-19' } as const;
    expect(fieldOf({ because: paid })).toBe('because');
    expect(fieldOf({ because: paid }, { correcting: true, before })).toBe('compensation222On');
    expect(registerDetailsOf({ because: paid, end: { compensation222On: '2026-10-19' } }, { ...about, correcting: true, before })).toMatchObject({ because: paid, end: { compensation222On: '2026-10-19', usedLeaveDays: 5 } });
    expect(fieldOf({ because: { kind: 'GARNISHMENT_LIFTED', on: '2026-10-21' } }, { correcting: true })).toBe('becauseOn');
    expect(registerDetailsOf({ because: { kind: 'GARNISHMENT_LIFTED', on: '2026-10-20' } }, { ...about, correcting: true, before }).garnishment).toBe(false);
});

it('counts three days for a garnishment and seven for a compensation or a decision, to a working day', () => {
    expect(registerFactDeadline('GARNISHMENT_RECEIVED', '2026-10-12')).toBe('2026-10-15');
    expect(registerFactDeadline('COMPENSATION_PAID', '2026-10-12')).toBe('2026-10-19');
    expect(registerFactDeadline('COURT_DECISION', '2026-10-10')).toBe('2026-10-19');
});
