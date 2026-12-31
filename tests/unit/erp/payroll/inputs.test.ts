/**
 * The parts of a frozen month that need no database (Inflect Business P23).
 * July 2026 has 23 working days on a five-day week and August 21.
 */
import { agreedMonthOf, monthScheduledDaysOf, payMonth, secondEmploymentIds, segmentsOf, type MoneyTerms } from '@/app-layer/usecases/erp/hr/payroll/inputs';
import type { ContractTerms } from '@/lib/erp/hr/contracts';
import type { TimeEmployment } from '@/app-layer/usecases/erp/hr/time-employments';

const terms = (over: Partial<ContractTerms> = {}): ContractTerms => ({
    id: 'v1', revision: 1, changeKind: 'INITIAL', correctsVersionId: null, effectiveFrom: '2026-01-05', termEndsOn: null,
    workDays: [1, 2, 3, 4, 5], dailyMinutes: 480, startMinute: 540, breakMinutes: 60, annualLeaveDays: 20, ...over,
});
/** 1,000.00 until the end of July, 1,200.00 from 1 August. */
const versions = [terms(), terms({ id: 'v2', revision: 2, changeKind: 'AMENDMENT', effectiveFrom: '2026-08-01' })];
const money = new Map<string, MoneyTerms>([
    ['v1', { salaryMinor: 100_000, currency: 'EUR', occupationCode: '4110' }], ['v2', { salaryMinor: 120_000, currency: 'EUR', occupationCode: '4110' }],
]);
const employment = (over: Partial<TimeEmployment> = {}): TimeEmployment => ({
    id: 'e1', bookId: 'b1', employeeId: 'p1', employmentNumber: 'E-1', status: 'ACTIVE', registeredStartOn: '2026-01-05', actualStartOn: '2026-01-05',
    endedOn: null, timeZone: 'Europe/Sofia', accountUserId: null, restricted: false, versions, ...over,
});
const july = payMonth('2026-07');
const august = payMonth('2026-08');

describe('what the month of an onset agreed', () => {
    it("is July's salary and allowances over July's days, whatever August pays", () => {
        // 1,000.00 + 115.00 a month over 23 days: 48.48 a day
        const components = [{ componentKind: 'PERMANENT_ALLOWANCE', amountMinor: 11_500 }, { componentKind: 'BONUS', amountMinor: 90_000 }];
        expect(agreedMonthOf({ versions }, '2026-07-31', money, components, 'EUR')).toEqual({ monthlyMinor: 111_500, scheduledDays: 23 });
        expect(agreedMonthOf({ versions }, '2026-08-03', money, [], 'EUR')).toEqual({ monthlyMinor: 120_000, scheduledDays: 21 });
    });

    it('is unknown before the contract, without a salary, and in another currency', () => {
        expect(agreedMonthOf({ versions }, '2025-12-31', money, [], 'EUR')).toBeNull();
        expect(agreedMonthOf({ versions }, '2026-07-31', new Map([['v1', { salaryMinor: 0, currency: 'EUR', occupationCode: '4110' }]]), [], 'EUR')).toBeNull();
        expect(agreedMonthOf({ versions }, '2026-07-31', money, [], 'BGN')).toBeNull();
        expect(agreedMonthOf({ versions }, '2026-07-31', new Map(), [], 'EUR')).toBeNull();
    });
});

describe('a month on its contracts', () => {
    it('counts the schedule and the days away', () => {
        expect(segmentsOf(employment(), july, new Set(['2026-07-15', '2026-07-18']), money)).toEqual([
            { contractVersionId: 'v1', from: '2026-07-01', to: '2026-07-31', salaryMinor: 100_000, currency: 'EUR', dailyMinutes: 480, scheduledDays: 23, absentDays: 1 },
        ]);
    });

    it('is empty for somebody who left the month before', () => {
        expect(segmentsOf(employment({ endedOn: '2026-07-31' }), august, new Set(), money)).toEqual([]);
        expect(monthScheduledDaysOf({ versions }, august)).toBe(21);
        expect(monthScheduledDaysOf({ versions: [] }, august)).toBe(0);
    });
});

describe('two employments of one person', () => {
    it('are both named, and nobody else', () => {
        const of = (id: string, employeeId: string) => ({ id, employeeId });
        expect([...secondEmploymentIds([of('e1', 'p1'), of('e2', 'p2'), of('e3', 'p1')])]).toEqual(['e1', 'e3']);
        expect(secondEmploymentIds([of('e1', 'p1'), of('e2', 'p2')]).size).toBe(0);
    });
});
