/**
 * What the pay-run usecases decide without the database (Inflect Business
 * P23): what a month still asks for, what stops an approval, which later
 * months a correction reached, how two payslips compare, and what a person may
 * name in the set-up.
 */
import { AUGUST, figuresOf, july, JULY, segment } from './fixtures';
import type { RequestContext } from '@/app-layer/types';
import { callerBlock, blockRefusal, changedPeople } from '@/app-layer/usecases/erp/hr/payroll/approval-check';
import { calculateSlip, inputPartsOf, type RebuiltPerson } from '@/app-layer/usecases/erp/hr/payroll/calculation';
import { compareFigures, totalsOf } from '@/app-layer/usecases/erp/hr/payroll/comparison';
import { asPayrollRefusal } from '@/app-layer/usecases/erp/hr/payroll/gate';
import { netChange, nextInstructionKey, openWithdrawals, standingByPerson, type StoredInstruction } from '@/app-layer/usecases/erp/hr/payroll/instruction-rows';
import { monthsMovedBy, type LaterMonth } from '@/app-layer/usecases/erp/hr/payroll/later-months';
import {
    withoutSicknessChanges, withoutSicknessDetail, withoutSicknessInput, withoutSicknessKeys,
} from '@/app-layer/usecases/erp/hr/payroll/medical-redaction';
import { payRunReceipt, runDates, storedSlip } from '@/app-layer/usecases/erp/hr/payroll/run-records';
import { mayApprovePayroll, mayPreparePayroll, requireMonth, requireOneOf, requireReference } from '@/app-layer/usecases/erp/hr/payroll/setup';
import { ConflictError } from '@/lib/errors/types';
import type { PayrollInput, PayslipLine } from '@/lib/erp/payroll/types';
import { PROFILE, rules } from './fixtures';
import { makeRequestContext } from '../../../helpers/make-context';

const instruction = (runId: string, employmentId: string, instructionAmount: string, instructionStatus: StoredInstruction['instructionStatus'] = 'PREPARED') =>
    ({ runId, employmentId, instructionAmount, instructionStatus });
/** The reason a refusal names, or what it said instead. */
const reasonOf = (act: () => unknown) => {
    try {
        act();
    } catch (err) {
        return (err as { details?: { reason?: string; field?: string } }).details ?? (err as Error).message;
    }
    return 'accepted';
};

describe('what a month still asks for', () => {
    it('adds up what stands and forgets what was withdrawn', () => {
        const all = [
            instruction('r1', 'a', '1435.56'), instruction('r2', 'a', '63.28'), instruction('r2', 'b', '10.00', 'WITHDRAWN'), instruction('r1', 'c', '0.10'),
        ];
        expect(standingByPerson(all)).toEqual(new Map([['a', 149_884], ['c', 10]]));
        expect(standingByPerson([])).toEqual(new Map());
    });

    it('refuses to guess at an amount it cannot read', () => {
        expect(() => standingByPerson([instruction('r1', 'a', '14,35')])).toThrow('cannot be read');
        expect(standingByPerson([instruction('r1', 'a', '14,35', 'WITHDRAWN')])).toEqual(new Map());
    });

    it('numbers the next instruction after every one this run wrote for that person', () => {
        const all = [instruction('r1', 'a', '1.00', 'WITHDRAWN'), instruction('r1', 'b', '1.00'), instruction('r2', 'a', '1.00')];
        expect([nextInstructionKey('r1', 'a', all), nextInstructionKey('r1', 'c', all)]).toEqual(['payroll:r1:a:2', 'payroll:r1:c:1']);
    });

    it('takes a correction by its difference and a regular payslip whole', () => {
        const slip = calculateSlip(july(), { ruleset: rules(JULY), profile: PROFILE }, null);
        const net = figuresOf(july()).totals.netPayMinor;
        expect(netChange(slip)).toBe(net);
        expect(netChange({ figures: null, delta: null })).toBe(0);
        const corrected = calculateSlip(july(), { ruleset: rules(JULY), profile: PROFILE }, [{ totals: slip.figures?.totals ?? totalsOf([]), funds: slip.figures?.funds ?? [] }]);
        expect(netChange(corrected)).toBe(0);
    });
});

describe('what stops an approval', () => {
    const slipOf = (input: PayrollInput) => {
        const { inputHash } = calculateSlip(input, { ruleset: rules(JULY), profile: PROFILE }, null);
        return { employmentId: input.employmentId, input, inputHash };
    };
    const now = (...inputs: PayrollInput[]) => new Map(inputs.map((i): [string, RebuiltPerson] => [
        i.employmentId, { inputHash: slipOf(i).inputHash, isolationCode: null, parts: inputPartsOf(i) },
    ]));

    it('names which part of what was read is different', () => {
        const read = [slipOf(july())];
        const changed = (...inputs: PayrollInput[]) => [...changedPeople(read, now(...inputs))].sort();
        expect(changed(july())).toEqual([]);
        expect(changed(july({ time: { REGULAR: { minutes: 480 * 22, days: 22 } } }))).toEqual(['TIME']);
        expect(changed(july({ segments: [segment({ salaryMinor: 100_001 })] }))).toEqual(['CONTRACT']);
        expect(changed(july({ components: [{ id: 'c', kind: 'BONUS', label: 'B', amountMinor: 1 }] }))).toEqual(['COMPONENTS']);
        expect(changed(july({ employmentId: 'e2' }))).toEqual(['PEOPLE']);
        expect(changed(july(), july({ employmentId: 'e2' }))).toEqual(['PEOPLE']);
        expect(changed()).toEqual(['PEOPLE']);
    });

    it('never calls a payslip it cannot read unchanged', () => {
        expect([...changedPeople([{ employmentId: 'e1', input: null, inputHash: null }], now(july()))].sort()).toEqual(['COMPONENTS', 'CONTRACT', 'TIME']);
    });

    it('asks who is reading in the order the approval does', () => {
        const base = makeRequestContext('OWNER', { userId: 'me' });
        const payroll = (approves: boolean): RequestContext => ({
            ...base,
            appPermissions: {
                ...base.appPermissions, erp: { ...base.appPermissions.erp, payroll_view: true },
                erp_hr: { ...base.appPermissions.erp_hr, payroll_approve: approves, payroll_prepare: true },
            },
        });
        const run = { runStatus: 'SUBMITTED' as const, preparedByUserId: 'a', submittedByUserId: 'b' };
        const me = payroll(true);
        expect(callerBlock(me, run)).toBeNull();
        expect(callerBlock(me, { ...run, runStatus: 'PREPARED', submittedByUserId: null })).toBe('NOT_SUBMITTED');
        expect(callerBlock(me, { ...run, submittedByUserId: 'me' })).toBe('SUBMITTED_BY_YOU');
        expect(callerBlock(me, { ...run, preparedByUserId: 'me', submittedByUserId: 'me' })).toBe('PREPARED_BY_YOU');
        expect(callerBlock(payroll(false), { ...run, preparedByUserId: 'me' })).toBe('NO_APPROVE_KEY');
        expect(callerBlock(payroll(false), { ...run, runStatus: 'APPROVED' })).toBe('ALREADY_DECIDED');
        expect(callerBlock(me, { ...run, runStatus: 'DISCARDED' })).toBe('ALREADY_DECIDED');
        expect([mayPreparePayroll(me), mayApprovePayroll(me), mayApprovePayroll(payroll(false))]).toEqual([true, true, false]);
        // The payroll key is a person's own: a role alone gives neither.
        expect([mayPreparePayroll(base), mayApprovePayroll(base), mayApprovePayroll({ ...me, apiKeyId: 'k' })]).toEqual([false, false, false]);
    });

    it('refuses with codes only', () => {
        expect(blockRefusal({ code: 'SOURCE_CHANGED', changed: ['TIME', 'RULES'] })).toMatchObject({ status: 409, details: { reason: 'ERP_PAYROLL_SOURCE_CHANGED', changed: ['TIME', 'RULES'] } });
        expect(blockRefusal({ code: 'NOT_RECONCILED', checks: ['JOURNAL'] })).toMatchObject({ details: { reason: 'ERP_PAYROLL_NOT_RECONCILED', checks: ['JOURNAL'] } });
        expect(blockRefusal({ code: 'RESULTS_CHANGED' })).toMatchObject({ details: { reason: 'ERP_PAYROLL_RESULTS_CHANGED' } });
    });

    it('reads a guard of the database as a refusal and leaves every other error alone', async () => {
        const raise = (message: string) => asPayrollRefusal(() => Promise.reject(new Error(message)));
        await expect(raise('P0001: ERP_PAYROLL_RUN_FIXED: an approved run is final')).rejects.toMatchObject({ status: 409, details: { reason: 'ERP_PAYROLL_RUN_FIXED' } });
        await expect(raise('connection lost')).rejects.toThrow('connection lost');
        const own = new ConflictError('No.', { reason: 'OURS' });
        await expect(asPayrollRefusal(() => Promise.reject(own))).rejects.toBe(own);
        await expect(asPayrollRefusal(() => Promise.resolve(7))).resolves.toBe(7);
    });
});

describe('the later months a correction reaches', () => {
    const carry = { dailyGrossMinor: 5_000, leaveDailyMinor: 4_800, leaveBaseMonthDays: 23 };
    const later = (periodCode: string, over: Partial<LaterMonth['input']> = {}, own: Partial<typeof carry> = {}): LaterMonth => ({
        periodCode, carry: { ...carry, ...own },
        input: { leaveDailyMinor: 4_800, leaveBaseMonthDays: 23, time: {}, unusedLeaveDays: 0, sickness: [], ...over },
    });
    const leave = { time: { PAID_LEAVE: { minutes: 480, days: 1 } } };
    const moved = (months: LaterMonth[], leaveDailyMinor = 5_000) => monthsMovedBy({ periodCode: JULY, carry: { ...carry, leaveDailyMinor } }, months);

    it('names a month that paid leave by a measure the correction moved, and no other', () => {
        expect(moved([later(AUGUST, leave)])).toEqual([AUGUST]);
        expect(moved([later(AUGUST, { unusedLeaveDays: 2 })])).toEqual([AUGUST]);
        expect(moved([later(AUGUST)])).toEqual([]);
        expect(moved([later(AUGUST, leave)], 4_800)).toEqual([]);
    });

    it('follows the measure through a month that has none of its own', () => {
        // August hands on what it was given; September used it.
        expect(moved([later('2026-09', leave), later(AUGUST)])).toEqual(['2026-09']);
        // August has a base of its own, so September never saw July's.
        expect(moved([later(AUGUST, {}, { leaveDailyMinor: 6_000 }), later('2026-09', { ...leave, leaveDailyMinor: 6_000 })])).toEqual([]);
        // A month nobody was paid for in between breaks the chain.
        expect(moved([later('2026-09', leave)])).toEqual([]);
    });
});

describe('who withdrew what is still open', () => {
    const at = (minute: number) => new Date(Date.UTC(2026, 6, 31, 9, minute));
    const made = (employmentId: string, minute: number, withdrawn: { by: string; minute: number } | null = null) => ({
        employmentId, instructionStatus: withdrawn ? 'WITHDRAWN' as const : 'PREPARED' as const, createdAt: at(minute),
        withdrawnAt: withdrawn ? at(withdrawn.minute) : null, withdrawnByUserId: withdrawn?.by ?? null,
    });

    it('names them until somebody else has put the person back on the list, and only for the people asked about', () => {
        const all = [
            made('a', 0, { by: 'u1', minute: 5 }),
            made('b', 0, { by: 'u2', minute: 5 }), made('b', 6),
            made('c', 0, { by: 'u3', minute: 5 }), made('c', 6, { by: 'u4', minute: 7 }),
            made('d', 0, { by: 'u5', minute: 5 }), made('e', 0),
        ];
        expect([...openWithdrawals(new Set(['a', 'b', 'c', 'e']), all)].sort()).toEqual(['u1', 'u4']);
        expect(openWithdrawals(new Set(), all).size).toBe(0);
    });
});

describe('what is left of a sickness without the medical key', () => {
    const line = (over: Partial<PayslipLine>): PayslipLine => ({
        key: 'base', section: 'EARNINGS', code: 'BASE_SALARY', amountMinor: 100, operands: {}, rule: null, sourceId: 'c1', ...over,
    });
    const lines = [
        line({}),
        line({ key: 'sick:2026-07-15', code: 'EMPLOYER_SICK_PAY', amountMinor: 70, operands: { days: 2, onsetOn: '2026-07-15' }, sourceId: 'absence-1' }),
        line({ key: 'sick:2026-07-27', code: 'EMPLOYER_SICK_PAY', amountMinor: 35, operands: { days: 1, onsetOn: '2026-07-27' }, sourceId: 'absence-2' }),
    ];

    it('keeps the days and the amount, numbers the sicknesses, and drops when they began and what they came from', () => {
        const [base, first, second] = withoutSicknessDetail(lines);
        expect(base).toEqual(lines[0]);
        expect(first).toEqual({ ...lines[1], key: 'sick-pay:1', operands: { days: 2 }, sourceId: null });
        expect(second).toEqual({ ...lines[2], key: 'sick-pay:2', operands: { days: 1 }, sourceId: null });
        expect(withoutSicknessKeys(lines).map((l) => l.key)).toEqual(['base', 'sick-pay:1', 'sick-pay:2']);
    });

    it('compares two months without saying the day either', () => {
        const sick = (key: string) => ({ key, code: 'EMPLOYER_SICK_PAY', section: 'EARNINGS' as const, nowMinor: 70, previousMinor: null });
        const change = { ...compareFigures(null, null), lines: [sick('sick:2026-07-15')] };
        expect(withoutSicknessChanges(change).lines).toEqual([sick('sick-pay:1')]);
    });

    it('gives the frozen input back without what was read of the sickness', () => {
        const ill = july({ sickness: [{ absenceIds: ['a1'], onsetOn: '2026-07-29', employerDays: 2, fundDays: 1, onsetMonthDailyGrossMinor: null }] });
        const left = withoutSicknessInput(ill);
        expect({ ...left, sickness: ill.sickness }).toEqual(ill);
        expect(JSON.stringify(left)).not.toMatch(/sickness"|2026-07-29|a1/);
    });
});

describe('how two months compare', () => {
    it('lists each step that differs, in payslip order, with null where a month has none', () => {
        const before = figuresOf(july());
        const after = figuresOf(july({ components: [{ id: 'c', kind: 'BONUS', label: 'B', amountMinor: 10_000 }] }));
        const change = compareFigures(after, before);
        expect(change.now?.cashGrossMinor).toBe((change.previous?.cashGrossMinor ?? 0) + 10_000);
        expect(change.lines.every((l) => l.nowMinor !== l.previousMinor)).toBe(true);
        expect(change.lines.filter((l) => l.previousMinor === null).map((l) => l.nowMinor)).toEqual([10_000]);
        expect(compareFigures(before, before).lines).toEqual([]);
        expect(compareFigures(null, before).lines.map((l) => l.nowMinor)).toEqual(before.lines.map(() => null));
        expect(compareFigures(null, null)).toEqual({ now: null, previous: null, lines: [] });
        expect(totalsOf([before, after]).netPayMinor).toBe(before.totals.netPayMinor + after.totals.netPayMinor);
    });
});

describe('what is stored and what is named', () => {
    it('reads a stored payslip back, and answers a write without a figure', () => {
        const row = {
            id: 's', runId: 'r', employmentId: 'e1', slipStatus: 'ISOLATED' as const, isolationCode: 'NO_PAY_TERMS', frozenInput: JSON.stringify(july()), inputHash: 'h',
            payslipFigures: null, payslipDelta: null, figuresHash: null,
        };
        expect(storedSlip(row)).toMatchObject({ input: july(), figures: null, delta: null, isolation: 'NO_PAY_TERMS' });
        expect(Object.keys(payRunReceipt({ id: 'r', runNumber: 1, runStatus: 'PREPARED', version: 1, resultsHash: 'x' }))).toEqual(
            ['id', 'runNumber', 'status', 'version', 'resultsHash', 'replayed']);
        const day = (d: string) => new Date(`${d}T00:00:00Z`);
        expect(runDates({ runKind: 'REGULAR', periodCode: JULY, accrualOn: day('2026-07-31'), paymentOn: day('2026-08-05'), withholdingOn: day('2026-08-04') })).toEqual({
            runKind: 'REGULAR', periodCode: JULY, accrualOn: '2026-07-31', paymentOn: '2026-08-05', withholdingOn: '2026-08-04',
        });
    });

    it('takes a month, a source and a choice, and names the field of anything else', () => {
        expect([requireMonth(JULY, 'm'), requireReference('  Letter 7 ', 's'), requireOneOf('B', ['A', 'B'], 'c')]).toEqual([JULY, 'Letter 7', 'B']);
        for (const [act, field] of [
            [() => requireMonth('2026-13', 'm'), 'm'], [() => requireReference(' x ', 's'), 's'], [() => requireReference('x'.repeat(501), 's'), 's'],
            [() => requireOneOf('C', ['A', 'B'], 'c'), 'c'],
        ] as const) expect(reasonOf(act)).toEqual({ reason: 'ERP_FIELD_INVALID', field });
    });
});
