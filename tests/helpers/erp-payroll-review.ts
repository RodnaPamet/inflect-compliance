/**
 * What the payroll review suites (Inflect Business P23) share: every step a
 * payroll team takes, asked of the real route handlers by the person who takes
 * it, and the shape a hand-worked payslip is written down in.
 *
 * Each suite mocks `getSessionOrThrow` to read `session` of `erp-hr-routes`.
 */
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import type { PrismaClient } from '@prisma/client';
import { PAYROLL_FUNDS, type PayrollFund, type PayslipTotals } from '@/lib/erp/payroll/types';
import { callPayroll, loadPayrollHandlers, payrollRoute } from './erp-payroll-routes';
import { handlers, loadHandlers, session } from './erp-hr-routes';
import { monthDays, type PaidPerson, type PayrollShop } from './erp-payroll-fixtures';

export interface Asked {
    readonly status: number;
    readonly reason: string | undefined;
    readonly text: string;
}
const read = async (res: Response): Promise<Asked> => {
    const text = await res.text();
    // The book of overtime comes as a file too.
    const json = JSON.parse(res.headers.get('content-type')?.includes('json') ? text : '{}') as { error?: { details?: { reason?: string } } };
    return { status: res.status, reason: json.error?.details?.reason, text };
};
/** `200`, or `409 ERP_…`. */
export const said = (a: Asked) => `${a.status} ${a.reason ?? ''}`.trim();

export async function loadReviewHandlers(): Promise<void> {
    await loadHandlers();
    await loadPayrollHandlers();
}

type Over = Omit<Parameters<typeof callPayroll>[1], 'slug'>;
/** Ask a payroll route as somebody. */
export async function ask(as: string, slug: string, name: string, over: Over = {}): Promise<Asked> {
    Object.assign(session, { userId: as, tenantId: slug });
    return read(await callPayroll(payrollRoute(name), { slug, ...over }));
}
/** Ask one of the employment, time and leave routes as somebody. */
export async function askHr(
    as: string, slug: string, name: string, params: Record<string, string>, over: { body?: unknown; query?: Record<string, string> } = {},
): Promise<Asked> {
    Object.assign(session, { userId: as, tenantId: slug });
    const [method, path] = name.split(' ');
    const query = new URLSearchParams(over.query ?? {}).toString();
    const req = new NextRequest(`http://localhost/api/t/${slug}/erp/hr/${path.replace(/\[(\w+)\]/g, (_, p: string) => params[p])}${query ? `?${query}` : ''}`, {
        method, headers: { 'content-type': 'application/json' }, ...(over.body === undefined ? {} : { body: JSON.stringify(over.body) }),
    });
    return read(await handlers.get(name)!(req, { params: Promise.resolve({ tenantSlug: slug, ...params }) }));
}
/** The answer's body, or a failure that says what was answered instead. */
export async function done<T = Record<string, unknown>>(asked: Promise<Asked>): Promise<T> {
    const a = await asked;
    if (a.status >= 300) throw new Error(`${a.status} ${a.text}`);
    return JSON.parse(a.text) as T;
}

// ─── A payslip worked out by hand ──────────────────────────────────────────

/** Cents by fund, in the order of the rate table: pensions, sickness, unemployment, accident, universal pension, health. */
type Six = readonly [number, number, number, number, number, number];
const HAND_FUNDS: readonly PayrollFund[] = ['PENSIONS', 'SICKNESS_MATERNITY', 'UNEMPLOYMENT', 'WORK_ACCIDENT', 'UNIVERSAL_PENSION', 'HEALTH'];

export interface Hand {
    readonly gross: number;
    readonly base: number;
    readonly employee: Six;
    readonly employer: Six;
    readonly taxBase: number;
    readonly tax: number;
    readonly deductions: number;
    readonly net: number;
    readonly cost: number;
}
export const sum = (values: readonly number[]) => values.reduce((n, v) => n + v, 0);

/** The totals a payslip must show for a hand-worked case. */
export const totalsOf = (h: Hand): PayslipTotals => ({
    cashGrossMinor: h.gross, benefitsInKindMinor: 0, insurableBaseMinor: h.base, employeeContributionsMinor: sum(h.employee),
    employerContributionsMinor: sum(h.employer), taxBaseMinor: h.taxBase, incomeTaxMinor: h.tax, netDeductionsMinor: h.deductions,
    netPayMinor: h.net, employerCostMinor: h.cost,
});
/** What each side pays into each fund, zeros included. */
export const fundsOf = (h: Hand) => Object.fromEntries(HAND_FUNDS.map((f, i) => [f, [h.employee[i], h.employer[i]]]));
export interface FundLine { readonly fund: PayrollFund; readonly employerMinor: number; readonly employeeMinor: number }
export const fundsPaid = (funds: readonly FundLine[]) =>
    Object.fromEntries(PAYROLL_FUNDS.filter((f) => f !== 'PROFESSIONAL_PENSION').map((f) => {
        const of = funds.filter((x) => x.fund === f);
        return [f, [sum(of.map((x) => x.employeeMinor)), sum(of.map((x) => x.employerMinor))]];
    }));

/** What some hand-worked payslips owe, by liability, and what they cost. */
export function owedBy(hands: readonly Hand[]) {
    const of = (indexes: readonly number[]) => sum(hands.map((h) => sum(indexes.map((i) => h.employee[i] + h.employer[i]))));
    return {
        NET_PAY: sum(hands.map((h) => h.net)), INCOME_TAX: sum(hands.map((h) => h.tax)), STATE_INSURANCE: of([0, 1, 2, 3]),
        SUPPLEMENTARY_PENSION: of([4]), PROFESSIONAL_PENSION: 0, HEALTH_INSURANCE: of([5]), NET_DEDUCTIONS: sum(hands.map((h) => h.deductions)),
    };
}

// ─── The steps, each by the person who takes it ────────────────────────────

export interface PayslipRead {
    readonly id: string;
    readonly totals: PayslipTotals | null;
    readonly funds: readonly (FundLine & { readonly baseMinor: number })[];
    readonly notices: readonly string[];
    readonly isolation: string | null;
    readonly correction: { readonly previous: PayslipTotals; readonly difference: PayslipTotals } | null;
    readonly netChangeMinor: number;
}
export interface RunReceipt { readonly id: string; readonly version: number; readonly resultsHash: string; readonly replayed?: boolean }

export class PayrollTeam {
    readonly slug: string;
    readonly bookId: string;
    readonly preparer: string;
    readonly approver: string;
    readonly hr: string;
    constructor(private readonly prisma: PrismaClient, readonly shop: PayrollShop) {
        this.slug = shop.ws.tenantId;
        this.bookId = shop.ws.bookId;
        this.preparer = shop.preparer.userId as string;
        this.approver = shop.approverId;
        this.hr = shop.hr.userId as string;
    }

    /** Put another salary in the contract, as a correction of what it said. */
    async salary(person: PaidPerson, baseSalary: string): Promise<void> {
        const v = await this.prisma.erpEmploymentContractVersion.findFirstOrThrow({ where: { employmentId: person.id }, orderBy: { revision: 'desc' } });
        const { version } = await this.prisma.erpEmployment.findUniqueOrThrow({ where: { id: person.id } });
        const day = (d: Date) => d.toISOString().slice(0, 10);
        await done(askHr(this.preparer, this.slug, 'POST employments/[employmentId]/contracts', { employmentId: person.id }, {
            body: {
                changeKind: 'CORRECTION', correctsVersionId: v.id, expectedVersion: version, commandId: `cmd-${randomUUID()}`,
                terms: {
                    signedOn: day(v.signedOn), effectiveFrom: day(v.effectiveFrom), positionTitle: v.positionTitle, occupationCode: v.occupationCode,
                    contractBasis: v.contractBasis, workDays: v.workDays, dailyMinutes: v.dailyMinutes, startMinute: v.startMinute,
                    breakMinutes: v.breakMinutes, annualLeaveDays: v.annualLeaveDays, baseSalary, salaryCurrency: 'EUR',
                },
            },
        }));
    }

    /** Time away, recorded by one person and approved by another. */
    async away(person: PaidPerson, absenceKind: 'PAID_LEAVE' | 'UNPAID_LEAVE' | 'SICKNESS', startsOn: string, endsOn: string): Promise<string> {
        const made = await done<{ id: string; version: number; status: string }>(askHr(this.preparer, this.slug, 'POST absences', {}, {
            body: { employmentId: person.id, absenceKind, startsOn, endsOn, commandId: `cmd-${randomUUID()}` },
        }));
        const row = await this.prisma.erpAbsence.findUniqueOrThrow({ where: { id: made.id } });
        if (row.absenceStatus !== 'APPROVED') {
            await done(askHr(this.approver, this.slug, 'POST absences/[absenceId]/decision', { absenceId: made.id }, { body: { approve: true, expectedVersion: row.version } }));
        }
        return made.id;
    }

    /** The schedule planned, confirmed as worked, and approved by somebody else. */
    async work(person: PaidPerson, from: string, to: string): Promise<void> {
        const { id: employmentId } = person;
        await done(askHr(this.hr, this.slug, 'POST shifts/plan', {}, { body: { employmentId, from, to, commandId: `cmd-${randomUUID()}` } }));
        const waiting = async (shiftKind: 'PLANNED' | 'WORKED') =>
            (await this.prisma.erpShift.findMany({ where: { employmentId, shiftKind, shiftStatus: 'RECORDED' }, select: { id: true } })).map((s) => s.id);
        await done(askHr(this.hr, this.slug, 'POST shifts/confirmations', {}, { body: { shiftIds: await waiting('PLANNED') } }));
        await done(askHr(this.approver, this.slug, 'POST shifts/approvals', {}, { body: { shiftIds: await waiting('WORKED') } }));
        const left = await waiting('WORKED');
        if (left.length > 0) throw new Error(`${left.length} shifts were not approved`);
    }

    async approveMonth(period: string): Promise<void> {
        const m = await done<{ revision: number; contentHash: string }>(askHr(this.approver, this.slug, 'GET months/[period]', { period }, { query: { bookId: this.bookId } }));
        await done(askHr(this.approver, this.slug, 'POST months/[period]/approval', { period }, {
            body: { bookId: this.bookId, expectedRevision: m.revision, contentHash: m.contentHash },
        }));
    }
    async reopenMonth(period: string): Promise<void> {
        const row = await this.prisma.erpTimeMonthApproval.findFirstOrThrow({ where: { tenantId: this.slug, periodCode: period }, orderBy: { revision: 'desc' } });
        await done(askHr(this.approver, this.slug, 'POST months/[period]/reopen', { period }, {
            body: { bookId: this.bookId, expectedVersion: row.version, reopenCause: 'LATE_ABSENCE' },
        }));
    }

    /** Ask for a month's run (or its correction) and say what was answered. */
    prepare(period: string, over: { command?: string; on?: string; correction?: boolean } = {}): Promise<Asked> {
        const days = monthDays(period);
        const on = over.on ?? days[days.length - 1];
        return ask(this.preparer, this.slug, over.correction ? 'POST corrections' : 'POST runs', {
            body: { bookId: this.bookId, periodCode: period, paymentOn: on, withholdingOn: on, commandId: over.command ?? `cmd-${randomUUID()}` },
        });
    }
    async approve(run: RunReceipt): Promise<RunReceipt> {
        const submitted = await done<RunReceipt>(ask(this.preparer, this.slug, 'POST runs/[runId]/submit', { ids: { runId: run.id }, body: { expectedVersion: run.version } }));
        return done<RunReceipt>(ask(this.approver, this.slug, 'POST runs/[runId]/approve', {
            ids: { runId: run.id }, body: { expectedVersion: submitted.version, resultsHash: submitted.resultsHash, acknowledgeSmallGroup: true, acknowledgeIsolated: false },
        }));
    }
    post(runId: string): Promise<Asked> {
        return ask(this.preparer, this.slug, 'POST runs/[runId]/posting', { ids: { runId } });
    }
    /** Prepare, submit, approve and post a month. */
    async pay(period: string): Promise<{ runId: string; journalId: string }> {
        const run = await this.approve(await done<RunReceipt>(this.prepare(period)));
        const { journalId } = await done<{ journalId: string }>(this.post(run.id));
        return { runId: run.id, journalId };
    }
    payslip(runId: string, person: PaidPerson): Promise<PayslipRead> {
        return done<PayslipRead>(ask(this.preparer, this.slug, 'GET runs/[runId]/payslips/[employmentId]', { ids: { runId, employmentId: person.id } }));
    }
    run<T>(runId: string): Promise<T> {
        return done<T>(ask(this.preparer, this.slug, 'GET runs/[runId]', { ids: { runId } }));
    }
}
