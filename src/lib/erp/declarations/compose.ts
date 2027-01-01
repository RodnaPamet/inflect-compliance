/**
 * One declaration, put together and checked (Inflect Business P24.1). Pure.
 *
 * Three figures of the same month are reached by different ways: the law's
 * rates on every person's record, the columns of declaration 6, and what the
 * payroll says is owed. One cent between any of them is a blocker that names
 * the liability, and nobody approves over it.
 *
 * @module lib/erp/declarations/compose
 */
import { canonicalJson } from '@/lib/canonical-json';
import { contributionsDueOn, correctionContributionsDueOn } from '@/lib/erp/payroll/deadlines';
import type { CalendarDay } from '@/lib/working-days';
import {
    D6_LIABILITY, FIELDS_OF_KIND, ZERO_D6,
    type D1Record, type D6Amounts, type D6Column, type D6ColumnKey, type DeclarationFinding, type DeclarationKind, type IncreaseBasis,
} from './contract';
import { columnFreeUntil, declarationDueOn, lastDayOfMonth, lateAccrualDueOn, recordFreeUntil } from './deadlines';
import { acceptedColumns, acceptedRecords, earliestCorrectedDay, planColumns, planRecords, sumD6, type FiledRecord, type PlannedRecord } from './plan';
import { contributionsOf, keyOf, type RecordOutcome } from './record';

export interface ComposeInput {
    readonly kind: DeclarationKind;
    readonly periodLabel: string;
    readonly today: CalendarDay;
    /** The approved runs it reads, in order. */
    readonly runs: ReadonlyArray<{ readonly runKind: 'REGULAR' | 'DELTA'; readonly accrualOn: CalendarDay }>;
    /** Everybody with an approved payslip for the month. Empty for withheld tax. */
    readonly people: ReadonlyArray<{ readonly employmentId: string; readonly outcome: RecordOutcome }>;
    /** Left out of the pay run for a specialist, and still not calculated. */
    readonly leftOut: readonly string[];
    /** What the payroll says is owed, over every run read. */
    readonly payroll: D6Amounts;
    /** The runs read withheld tax on food vouchers. No source says which declaration carries it. */
    readonly voucherTax: boolean;
    /** A pay run of the month is prepared and not decided. */
    readonly runWaiting: boolean;
    /** Everything filed before for this kind and month, in order. */
    readonly filedRecords: readonly FiledRecord[];
    readonly filedColumns: ReadonlyArray<D6Column & { readonly accepted: boolean }>;
    readonly increaseBasis: IncreaseBasis | null;
    /** The authority permitted a correction after its last free day. */
    readonly permitted: boolean;
}

export interface ComposedDeclaration {
    readonly records: readonly PlannedRecord[];
    readonly columns: readonly D6Column[];
    readonly findings: readonly DeclarationFinding[];
    /** What the month owes in all, and when the part this declares is paid by. */
    readonly owed: D6Amounts;
    readonly payBy: CalendarDay;
    /** By when it is filed. */
    readonly dueOn: CalendarDay;
}

/** The new column's month, code and day, and whether somebody has to say what the increase is. */
function nextColumn(i: ComposeInput, first: boolean): { readonly key: D6ColumnKey; readonly basisNeeded: boolean } {
    if (i.kind === 'TAX') return { key: { columnMonth: i.periodLabel, paymentCode: '8', columnDay: lastDayOfMonth(i.periodLabel) }, basisNeeded: false };
    const regular = i.runs.find((r) => r.runKind === 'REGULAR') ?? i.runs[0];
    const accrualOn = (first ? regular : i.runs[i.runs.length - 1])?.accrualOn ?? lastDayOfMonth(i.periodLabel);
    const late = !first && accrualOn > contributionsDueOn(i.periodLabel);
    if (late && i.increaseBasis === 'ADDITIONAL_INCOME') return { key: { columnMonth: i.periodLabel, paymentCode: '6', columnDay: accrualOn }, basisNeeded: false };
    return { key: { columnMonth: i.periodLabel, paymentCode: '5', columnDay: lastDayOfMonth(accrualOn.slice(0, 7)) }, basisNeeded: late && i.increaseBasis === null };
}

export function composeDeclaration(i: ComposeInput): ComposedDeclaration {
    const findings: DeclarationFinding[] = [];
    const block = (code: DeclarationFinding['code'], about: Omit<DeclarationFinding, 'code' | 'severity'> = {}) => findings.push({ code, severity: 'BLOCKER', ...about });
    const warn = (code: DeclarationFinding['code'], employmentId?: string) => findings.push({ code, severity: 'WARNING', ...(employmentId ? { employmentId } : {}) });

    const desired = new Map<string, D1Record>();
    const owners = new Map<string, string>();
    let allWritten = true;
    for (const { employmentId, outcome } of i.people) {
        if (!outcome.record) {
            allWritten = false;
            for (const code of outcome.problems) block(code, { employmentId });
            continue;
        }
        const key = canonicalJson(keyOf(outcome.record));
        const other = owners.get(key);
        if (other) for (const id of [other, employmentId]) block('SAME_PERSON_TWICE', { employmentId: id });
        owners.set(key, employmentId);
        desired.set(employmentId, outcome.record);
        if (outcome.record.unpaidLeaveDays > 0) warn('UNPAID_LEAVE_COUNT', employmentId);
    }
    for (const employmentId of i.leftOut) warn('PERSON_LEFT_OUT', employmentId);
    if (i.runWaiting) warn('PAY_RUN_WAITING');
    if (i.voucherTax && i.kind === 'TAX') warn('VOUCHER_TAX_APART');

    const fields = FIELDS_OF_KIND[i.kind];
    const owed: D6Amounts = i.kind === 'TAX' ? { ...ZERO_D6, incomeTaxMinor: i.payroll.incomeTaxMinor } : sumD6([...desired.values()].map(contributionsOf));
    // With somebody's record missing the totals differ by that person, which is already said.
    if (allWritten) for (const f of fields) if (owed[f] !== i.payroll[f]) block('PAYROLL_DIFFERS', { liability: D6_LIABILITY[f] });

    const held = acceptedColumns(i.filedColumns);
    const records = i.kind === 'TAX' ? [] : planRecords(desired, acceptedRecords(i.filedRecords));
    const next = nextColumn(i, held.length === 0);
    const plan = planColumns(owed, held, next.key);
    if (plan.problem) block(plan.problem);
    if (next.basisNeeded && plan.columns.some((c) => c.columnCode === 'REGULAR')) block('INCREASE_BASIS_NEEDED');

    const lowered = earliestCorrectedDay(plan.columns);
    if (!i.permitted && ((records.length > 0 && i.today > recordFreeUntil(i.periodLabel)) || (lowered !== null && i.today > columnFreeUntil(lowered)))) block('PERMISSION_NEEDED');

    const newest = i.runs[i.runs.length - 1];
    const lateAccrual = i.kind === 'CONTRIBUTIONS' && held.length > 0 && newest !== undefined && newest.accrualOn > contributionsDueOn(i.periodLabel) ? newest.accrualOn : null;
    const dueOn = lateAccrual ? lateAccrualDueOn(lateAccrual) : declarationDueOn(i.kind, i.periodLabel);
    if (i.today > dueOn) warn('OVERDUE');
    return {
        records, columns: plan.columns, findings, owed, dueOn,
        payBy: lateAccrual ? correctionContributionsDueOn(lateAccrual) : declarationDueOn(i.kind, i.periodLabel),
    };
}
