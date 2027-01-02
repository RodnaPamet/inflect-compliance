/**
 * Everything one employer's year is made from (Inflect Business P32.3): the
 * approved pay runs paid in it, each person's payslips and employment, and
 * who the person is.
 *
 * A run counts in the year its wages are paid and its tax is withheld in.
 * Nothing here decides access: each caller asks its own key first.
 */
import type { PrismaTx } from '@/lib/db-context';
import { internal } from '@/lib/errors/types';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { monthAfter } from '@/lib/erp/payroll/deadlines';
import type { PayslipFigures } from '@/lib/erp/payroll/types';
import { payrollYearOf, type YearSlip } from '@/lib/erp/hr/year-end/payroll-year';
import type { PayrollYear } from '@/lib/erp/hr/year-end/contract';
import { yearDays } from '@/lib/erp/hr/year-end/rules';
import type { SettleInput } from '@/lib/erp/hr/year-end/settle';
import { PAY_RUN_PEOPLE_MAX } from '../payroll/inputs';
import { payTotalsOf } from '../payroll/run-records';
import { yearDigest } from './guards';

/** Twelve months, the one before, and a correction or two of each. More is not read in part. */
export const RUNS_MAX = 120;
/** People times runs: a whole year of the largest payroll. */
const SLIPS_MAX = PAY_RUN_PEOPLE_MAX * 40;

interface SlipRef { readonly id: string; readonly employmentId: string; readonly periodCode: string; readonly sequence: number; readonly counts: boolean }

/** One person, as the year's payroll and records know them. */
export interface YearSubject {
    readonly employeeId: string;
    /** The name on their document; null until it is recorded. */
    readonly person: SettleInput['person'];
    readonly employedAtYearEnd: boolean;
    readonly runs: SettleInput['runs'];
    readonly slips: readonly SlipRef[];
    /** Keyed digest of everything above and of the employer. */
    readonly sourceHash: string;
}

export interface YearSource {
    readonly bookId: string;
    readonly taxYear: number;
    readonly employer: SettleInput['employer'];
    readonly subjects: ReadonlyMap<string, YearSubject>;
    /** What payroll itself adds up to over the approved runs of the year. */
    readonly payroll: { readonly incomeTaxMinor: number; readonly contributionsMinor: number };
}

const monthsOf = (from: string, to: string): string[] => {
    const out: string[] = [];
    for (let month = from; month <= to; month = monthAfter(month)) out.push(month);
    return out;
};

/** The whole year, or one person's part of it. */
export async function yearSourceInTx(db: PrismaTx, tenantId: string, bookId: string, taxYear: number, employeeId?: string): Promise<YearSource> {
    const first = dayAsDate(`${taxYear}-01-01`);
    const last = dayAsDate(yearDays(taxYear).yearEnd);
    const inYear = { gte: first, lte: last };
    const book = await db.erpBook.findFirstOrThrow({ where: { id: bookId, tenantId }, select: { taxpayerId: true, entityLabel: true } });
    const employer = { id: book.taxpayerId, name: book.entityLabel };
    const paid = await db.erpPayRun.findMany({
        where: { tenantId, bookId, runStatus: { not: 'DISCARDED' }, OR: [{ paymentOn: inYear }, { withholdingOn: inYear }] }, orderBy: [{ periodCode: 'asc' }, { sequence: 'asc' }], take: RUNS_MAX + 1,
        select: { id: true, periodCode: true, sequence: true, runStatus: true, paymentOn: true, withholdingOn: true, postedAt: true, totalsJson: true },
    });
    if (paid.length > RUNS_MAX) throw internal('A year holds more pay runs than one settlement reads.');
    const approved = paid.filter((r) => r.runStatus === 'APPROVED');
    const counts = new Map(approved.map((r) => [r.id, r]));
    // Every approved run of the year's own months, and what a correction paid in the year is measured against.
    const months = [...new Set([...approved.map((r) => r.periodCode), ...monthsOf(`${taxYear - 1}-12`, `${taxYear}-12`)])];
    const runs = await db.erpPayRun.findMany({ where: { tenantId, bookId, runStatus: 'APPROVED', periodCode: { in: months } }, orderBy: { id: 'asc' }, take: RUNS_MAX * 2 + 1, select: { id: true, periodCode: true, sequence: true } });
    if (runs.length > RUNS_MAX * 2) throw internal('A year holds more pay runs than one settlement reads.');
    const runOf = new Map(runs.map((r) => [r.id, r]));
    const rows = await db.erpPayslip.findMany({
        where: { tenantId, runId: { in: runs.map((r) => r.id) }, ...(employeeId === undefined ? {} : { employment: { employeeId } }) }, take: SLIPS_MAX + 1, orderBy: { id: 'asc' },
        select: { id: true, runId: true, employmentId: true, slipStatus: true, figuresHash: true, employment: { select: { employeeId: true } } },
    });
    if (rows.length > SLIPS_MAX) throw internal('A year holds more payslips than one settlement reads.');
    const paidIn = new Set(rows.filter((r) => counts.has(r.runId)).map((r) => r.employment.employeeId));
    const waiting = new Set(paid.length === approved.length ? [] : (await db.erpPayslip.findMany({
        where: { tenantId, runId: { in: paid.filter((r) => r.runStatus !== 'APPROVED').map((r) => r.id) } }, distinct: ['employmentId'], take: SLIPS_MAX, select: { employment: { select: { employeeId: true } } },
    })).map((r) => r.employment.employeeId));
    const ids = [...paidIn];
    const employments = ids.length === 0 ? [] : await db.erpEmployment.findMany({
        where: { tenantId, bookId, employeeId: { in: ids }, status: { notIn: ['CANCELLED', 'PREPARING'] } }, orderBy: { id: 'asc' }, take: ids.length * 20,
        select: { id: true, employeeId: true, scheduledStartOn: true, registeredStartOn: true, actualStartOn: true, endedOn: true },
    });
    const records = ids.length === 0 ? [] : await db.erpEmployeeStatutoryRecord.findMany({
        where: { tenantId, employeeId: { in: ids } }, take: ids.length, select: { employeeId: true, statutoryName: true, identifierKind: true, personalIdentifier: true },
    });
    const personOf = new Map(records.map((r) => [r.employeeId, { statutoryName: r.statutoryName, identType: r.identifierKind === 'EGN' ? 0 as const : 1 as const, identifier: r.personalIdentifier }]));
    const slipsOf = Map.groupBy(rows, (r) => r.employment.employeeId);
    const workOf = Map.groupBy(employments, (e) => e.employeeId);

    const subjects = new Map<string, YearSubject>();
    for (const id of ids) {
        const mine = slipsOf.get(id) ?? [];
        const slips = mine.filter((s) => s.slipStatus === 'CALCULATED').map((s) => ({ id: s.id, employmentId: s.employmentId, periodCode: runOf.get(s.runId)!.periodCode, sequence: runOf.get(s.runId)!.sequence, counts: counts.has(s.runId) }));
        const here = mine.filter((s) => counts.has(s.runId)).map((s) => counts.get(s.runId)!);
        const held = new Set(slips.map((s) => `${s.employmentId}:${s.periodCode}`));
        // The newest word of a month paid in the year is that a specialist has to work it out.
        const leftOut = mine.some((s) => s.slipStatus !== 'CALCULATED' && counts.has(s.runId)
            && !mine.some((o) => o.employmentId === s.employmentId && runOf.get(o.runId)!.periodCode === runOf.get(s.runId)!.periodCode && runOf.get(o.runId)!.sequence > runOf.get(s.runId)!.sequence));
        let employedAtYearEnd = false;
        const missing: string[] = [];
        for (const e of workOf.get(id) ?? []) {
            const start = dateAsDay(e.actualStartOn ?? e.registeredStartOn ?? e.scheduledStartOn);
            const end = e.endedOn === null ? null : dateAsDay(e.endedOn);
            if (start > yearDays(taxYear).yearEnd) continue;
            if (end === null || end >= yearDays(taxYear).yearEnd) employedAtYearEnd = true;
            const from = start.slice(0, 7) < `${taxYear - 1}-12` ? `${taxYear - 1}-12` : start.slice(0, 7);
            const to = end === null || end > `${taxYear}-12-31` ? `${taxYear}-12` : end.slice(0, 7);
            missing.push(...monthsOf(from, to).filter((m) => !held.has(`${e.id}:${m}`)));
        }
        const state = {
            waiting: waiting.has(id), leftOut, datesSplit: here.some((r) => dateAsDay(r.paymentOn).slice(0, 4) !== dateAsDay(r.withholdingOn).slice(0, 4)), unposted: here.some((r) => r.postedAt === null),
            count: here.length, monthsMissing: missing.some((m) => !m.endsWith('-12')), decemberMissing: missing.some((m) => m.endsWith('-12')),
        };
        const person = personOf.get(id) ?? null;
        const { unposted: _unposted, decemberMissing: _december, ...decides } = state;
        subjects.set(id, {
            employeeId: id, person, employedAtYearEnd, runs: state, slips,
            // Posting a run changes nothing that was settled from it, and neither does a run paid in another year.
            sourceHash: yearDigest('source', { bookId, taxYear, employeeId: id, employer, person, employedAtYearEnd, runs: decides, slips: mine.filter((s) => counts.has(s.runId)).map((s) => [s.id, s.slipStatus, s.figuresHash]) }),
        });
    }
    let incomeTaxMinor = 0;
    let contributionsMinor = 0;
    for (const r of approved) {
        const { totals } = payTotalsOf(r.totalsJson);
        incomeTaxMinor += totals.incomeTaxMinor;
        contributionsMinor += totals.employeeContributionsMinor;
    }
    return { bookId, taxYear, employer, subjects, payroll: { incomeTaxMinor, contributionsMinor } };
}

/** What these payslips gave one person over the year. */
export async function payrollOfSubjectInTx(db: PrismaTx, tenantId: string, subject: YearSubject): Promise<PayrollYear> {
    // A month nothing was paid for in the year says nothing about it.
    const months = new Set(subject.slips.filter((s) => s.counts).map((s) => `${s.employmentId}:${s.periodCode}`));
    const wanted = new Map(subject.slips.filter((s) => months.has(`${s.employmentId}:${s.periodCode}`)).map((s) => [s.id, s]));
    const rows = await db.erpPayslip.findMany({ where: { tenantId, id: { in: [...wanted.keys()] } }, select: { id: true, payslipFigures: true }, orderBy: { id: 'asc' }, take: wanted.size });
    return payrollYearOf(rows.flatMap((r): YearSlip[] => {
        const ref = wanted.get(r.id);
        return ref === undefined || r.payslipFigures === null ? [] : [{ employmentId: ref.employmentId, periodCode: ref.periodCode, sequence: ref.sequence, counts: ref.counts, figures: JSON.parse(r.payslipFigures) as PayslipFigures }];
    }));
}
