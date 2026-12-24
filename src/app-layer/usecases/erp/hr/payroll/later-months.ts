/**
 * Which later months a correction reaches (Inflect Business P23).
 *
 * Paid leave is measured by the last month before it that has a base, and sick
 * pay by the month a spell began in. A correction of that month moves the
 * measure, and the later month was already approved with the old one: a person
 * looks at it, and corrects it too when its own run says so.
 */
import type { PrismaTx } from '@/lib/db-context';
import { internal } from '@/lib/errors/types';
import { monthOfDay } from '@/lib/erp/payroll/deadlines';
import type { PayrollInput, PayslipFigures } from '@/lib/erp/payroll/types';
import { addCalendarDays } from '@/lib/working-days';
import { effectiveFiguresInTx, figuresKey, payMonth } from './inputs';
import { storedSlip, payslipSelect, type PayRunRow, type StoredSlip } from './run-records';

type Carry = PayslipFigures['carry'];

/** One approved month of somebody's, as it stands: what it read and what it came to. */
export interface LaterMonth {
    readonly periodCode: string;
    readonly input: Pick<PayrollInput, 'leaveDailyMinor' | 'leaveBaseMonthDays' | 'time' | 'unusedLeaveDays' | 'sickness'>;
    readonly carry: Carry;
}

type LeaveBase = Pick<Carry, 'leaveDailyMinor' | 'leaveBaseMonthDays'>;
const sameBase = (a: LeaveBase, b: LeaveBase) =>
    a.leaveDailyMinor === b.leaveDailyMinor && (a.leaveBaseMonthDays ?? null) === (b.leaveBaseMonthDays ?? null);

const monthAfter = (periodCode: string) => monthOfDay(addCalendarDays(payMonth(periodCode).endsOn, 1));

/** One person's later months that used a measure the corrected month no longer gives. */
export function monthsMovedBy(corrected: { readonly periodCode: string; readonly carry: Carry }, later: readonly LaterMonth[]): string[] {
    const out: string[] = [];
    let base: LeaveBase = corrected.carry;
    let reachedTo = corrected.periodCode;
    for (const m of [...later].sort((a, b) => (a.periodCode < b.periodCode ? -1 : 1))) {
        // The leave base goes from one month to the next, as long as nobody's month is missing between.
        const follows = m.periodCode === monthAfter(reachedTo);
        const usesLeave = (m.input.time.PAID_LEAVE?.days ?? 0) + m.input.unusedLeaveDays > 0;
        const sick = m.input.sickness.some((s) =>
            monthOfDay(s.onsetOn) === corrected.periodCode && s.onsetMonthDailyGrossMinor !== corrected.carry.dailyGrossMinor);
        if ((follows && usesLeave && !sameBase(base, m.input)) || sick) out.push(m.periodCode);
        if (follows) {
            reachedTo = m.periodCode;
            // A month with no base of its own hands on the one it was given.
            if (!sameBase(m.carry, m.input)) base = m.carry;
        }
    }
    return out;
}

const LATER_SLIPS_MAX = 50_000;

/** The later approved months, by code, whose leave or sick pay this correction moved. A regular run moves none. */
export async function laterMonthsToReviewInTx(db: PrismaTx, tenantId: string, run: PayRunRow, slips: readonly StoredSlip[]): Promise<string[]> {
    const people = slips.filter((s) => s.figures !== null).map((s) => s.employmentId);
    if (run.runKind !== 'DELTA' || run.runStatus === 'DISCARDED' || people.length === 0) return [];
    const rows = await db.erpPayslip.findMany({
        where: {
            tenantId, employmentId: { in: people }, slipStatus: 'CALCULATED',
            run: { bookId: run.bookId, runStatus: 'APPROVED', periodCode: { gt: run.periodCode } },
        },
        select: { id: true, employmentId: true, run: { select: { periodCode: true, sequence: true } } }, take: LATER_SLIPS_MAX + 1,
    });
    if (rows.length > LATER_SLIPS_MAX) throw internal('Too many later payslips to compare with one correction.');
    if (rows.length === 0) return [];
    const latest = new Map<string, (typeof rows)[number]>();
    for (const row of rows) {
        const key = figuresKey(row.employmentId, row.run.periodCode);
        const seen = latest.get(key);
        if (!seen || seen.run.sequence < row.run.sequence) latest.set(key, row);
    }
    const monthOf = new Map([...latest.values()].map((r) => [r.id, r.run.periodCode]));
    const stored = await db.erpPayslip.findMany({ where: { tenantId, id: { in: [...monthOf.keys()] } }, select: payslipSelect, take: LATER_SLIPS_MAX });
    const laterOf = new Map<string, LaterMonth[]>();
    for (const { id, employmentId, input, figures } of stored.map(storedSlip)) {
        const periodCode = monthOf.get(id);
        if (periodCode === undefined || input === null || figures === null) continue;
        laterOf.set(employmentId, [...(laterOf.get(employmentId) ?? []), { periodCode, input, carry: figures.carry }]);
    }
    // An approved month reads what is in effect; one still to be approved, what it would make so.
    const inEffect = run.runStatus === 'APPROVED'
        ? await effectiveFiguresInTx(db, tenantId, run.bookId, people, [run.periodCode])
        : new Map(slips.flatMap((s) => (s.figures === null ? [] : [[figuresKey(s.employmentId, run.periodCode), s.figures] as const])));
    const moved = new Set<string>();
    for (const id of people) {
        const carry = inEffect.get(figuresKey(id, run.periodCode))?.carry;
        if (carry) for (const m of monthsMovedBy({ periodCode: run.periodCode, carry }, laterOf.get(id) ?? [])) moved.add(m);
    }
    return [...moved].sort();
}
