/**
 * Every payroll route handler (Inflect Business P23): the key it asks, a
 * request it admits, and what it hands its usecase. A handler on disk that is
 * not here fails `payroll-routes.test.ts`.
 */
import { NextRequest } from 'next/server';
import { PAYROLL_POSTING_ROLES } from '@/lib/erp/payroll/posting';
import { repoRelativeFiles } from './repo-files';

export const PAYROLL_ROOT = 'src/app/api/t/[tenantSlug]/erp/hr/payroll/';
export type PayrollRouteKey = 'erp_hr.view' | 'erp_hr.payroll_prepare' | 'erp_hr.payroll_approve' | 'erp_hr.team_view' | 'erp_accounting.view' | 'erp_accounting.accounting_manage';

export interface PayrollRoute {
    readonly method: 'GET' | 'POST' | 'PUT';
    readonly path: string;
    /** Any one of them admits. */
    readonly keys: readonly PayrollRouteKey[];
    /** `file.function` of the usecase. */
    readonly usecase: string;
    readonly query?: Readonly<Record<string, string>>;
    readonly body?: Readonly<Record<string, unknown>>;
    /** What the usecase is given after the context. */
    readonly args: readonly unknown[];
    /** The answer is a 201 when it wrote something, and a 200 when it had already. */
    readonly creates?: true;
    /** The answer is a file, not JSON. */
    readonly file?: true;
}

const HASH = 'a'.repeat(64);
export const PAYROLL_IDS = { profileId: 'profile-1', employmentId: 'employment-1', componentId: 'component-1', runId: 'run-1', payslipId: 'payslip-1', instructionId: 'instruction-1', agreementId: 'agreement-1' } as const;
const { profileId, employmentId, componentId, runId, payslipId, instructionId, agreementId } = PAYROLL_IDS;
const bookId = 'book-1';
const commandId = 'command-0001';
const accounts = Object.fromEntries(PAYROLL_POSTING_ROLES.map((r) => [r, `account-${r}`]));
const review = { rulesetCode: 'BG-2026-08', rulesetHash: HASH, verdict: 'APPROVED', evidenceReference: 'SYN-REVIEW' };
const profile = {
    effectiveFrom: '2026-07', economicActivityCode: '6920', workAccidentBp: 40, occupationFloors: { '2': '1200.00' }, overtimeBp: 5000, holidayBp: 10000,
    nightPerHourMilli: 100000, sourceReference: 'SYN-PROFILE', commandId,
};
const terms = {
    effectiveFrom: '2026-07', workerKind: 'STANDARD', labourCategory: 'III', pensionCohort: 'BORN_FROM_1960', sourceReference: 'SYN-TERMS', expectedNumber: 0,
};
const reliefs = {
    effectiveFrom: '2027-01', children: [{ bornOn: '2015-03-09', disabled: false }], reducedCapacity: null, sourceReference: 'SYN-RELIEFS', expectedNumber: 0,
};
const component = { componentKind: 'BONUS', label: 'Bonus', amount: '100.00', fromPeriod: '2026-07', toPeriod: '2026-07', sourceReference: 'SYN-BONUS', commandId };
const run = { bookId, periodCode: '2026-07', paymentOn: '2026-07-31', withholdingOn: '2026-07-31', accrualOn: '2026-07-31', note: null, commandId };
const approval = { expectedVersion: 2, resultsHash: HASH, acknowledgeIsolated: true, acknowledgeSmallGroup: false };
const discard = { expectedVersion: 1, discardCode: 'OTHER', note: 'Asked twice' };

const agreement = { fromYear: 2027, yearHours: 200, sourceReference: 'SYN-AGREEMENT', expectedNumber: 0 };
const payments = { instructionKeys: ['key-1'], commandId };
const withdrawal = { expectedVersion: 1, withdrawalCode: 'WRONG_ACCOUNT', confirmNotPaid: true };

const VIEW = ['erp_hr.view'] as const;
const PREPARE = ['erp_hr.payroll_prepare'] as const;
const APPROVE = ['erp_hr.payroll_approve'] as const;
const OWN = ['erp_hr.team_view'] as const;

export const PAYROLL_ROUTES: readonly PayrollRoute[] = [
    { method: 'GET', path: 'books', keys: VIEW, usecase: 'run-views.listErpPayrollBooks', args: [] },
    { method: 'GET', path: 'rules', keys: VIEW, usecase: 'rule-reviews.listErpPayrollRulesets', query: { bookId }, args: [bookId] },
    { method: 'POST', path: 'rules', keys: APPROVE, usecase: 'rule-reviews.reviewErpPayrollRuleset', body: { bookId, ...review }, args: [bookId, review], creates: true },
    { method: 'GET', path: 'profiles', keys: VIEW, usecase: 'profiles.listErpPayrollProfiles', query: { bookId }, args: [bookId] },
    { method: 'POST', path: 'profiles', keys: PREPARE, usecase: 'profiles.proposeErpPayrollProfile', body: { bookId, ...profile }, args: [bookId, profile], creates: true },
    {
        method: 'POST', path: 'profiles/[profileId]/decision', keys: APPROVE, usecase: 'profiles.decideErpPayrollProfile',
        body: { expectedVersion: 1, decision: 'APPROVED' }, args: [profileId, { expectedVersion: 1, decision: 'APPROVED' }],
    },
    { method: 'GET', path: 'overtime-agreements', keys: VIEW, usecase: 'overtime-agreements.listErpOvertimeAgreements', query: { bookId }, args: [bookId] },
    {
        method: 'POST', path: 'overtime-agreements', keys: PREPARE, usecase: 'overtime-agreements.proposeErpOvertimeAgreement',
        body: { bookId, ...agreement }, args: [bookId, agreement], creates: true,
    },
    {
        method: 'POST', path: 'overtime-agreements/[agreementId]/decision', keys: APPROVE, usecase: 'overtime-agreements.decideErpOvertimeAgreement',
        body: { expectedVersion: 1, decision: 'APPROVED' }, args: [agreementId, { expectedVersion: 1, decision: 'APPROVED' }],
    },
    { method: 'GET', path: 'overtime-book', keys: VIEW, usecase: 'overtime-book.readErpOvertimeBook', query: { bookId, year: '2027' }, args: [bookId, 2027] },
    {
        method: 'GET', path: 'overtime-book/export', keys: VIEW, usecase: 'overtime-book.exportErpOvertimeBook', query: { bookId, year: '2027', form: 'BOOK_CSV' },
        args: [bookId, { year: 2027, form: 'BOOK_CSV' }, 'en'], file: true,
    },
    { method: 'GET', path: 'posting-map', keys: VIEW, usecase: 'posting-maps.readErpPayrollPostingMap', query: { bookId }, args: [bookId] },
    {
        method: 'PUT', path: 'posting-map', keys: PREPARE, usecase: 'posting-maps.setErpPayrollPostingMap',
        body: { bookId, expectedMapNumber: 0, accounts }, args: [bookId, { expectedMapNumber: 0, accounts }],
    },
    { method: 'GET', path: 'employments/[employmentId]/terms', keys: VIEW, usecase: 'pay-terms.listErpPayTerms', args: [employmentId] },
    { method: 'POST', path: 'employments/[employmentId]/terms', keys: PREPARE, usecase: 'pay-terms.recordErpPayTerms', body: terms, args: [employmentId, terms], creates: true },
    { method: 'GET', path: 'employments/[employmentId]/reliefs', keys: VIEW, usecase: 'reliefs.listErpReliefStatements', args: [employmentId] },
    {
        method: 'POST', path: 'employments/[employmentId]/reliefs', keys: PREPARE, usecase: 'reliefs.recordErpReliefStatement',
        body: reliefs, args: [employmentId, reliefs], creates: true,
    },
    { method: 'GET', path: 'employments/[employmentId]/components', keys: VIEW, usecase: 'components.listErpPayComponents', args: [employmentId] },
    {
        method: 'POST', path: 'employments/[employmentId]/components', keys: PREPARE, usecase: 'components.addErpPayComponent',
        body: component, args: [employmentId, component], creates: true,
    },
    {
        method: 'POST', path: 'components/[componentId]/end', keys: PREPARE, usecase: 'components.endErpPayComponent',
        body: { employmentId, expectedVersion: 1, toPeriod: '2026-08' }, args: [employmentId, componentId, { expectedVersion: 1, toPeriod: '2026-08' }],
    },
    {
        method: 'GET', path: 'runs', keys: VIEW, usecase: 'run-views.listErpPayRuns',
        query: { bookId, periodCode: '2026-07', status: 'APPROVED', pageSize: '20', cursor: '7' },
        args: [{ bookId, periodCode: '2026-07', status: 'APPROVED', pageSize: 20, cursor: '7' }],
    },
    { method: 'POST', path: 'runs', keys: PREPARE, usecase: 'runs.prepareErpPayRun', body: run, args: [run], creates: true },
    { method: 'POST', path: 'corrections', keys: PREPARE, usecase: 'runs.prepareErpPayRunCorrection', body: run, args: [run], creates: true },
    { method: 'GET', path: 'runs/[runId]', keys: VIEW, usecase: 'run-views.getErpPayRun', args: [runId] },
    { method: 'POST', path: 'runs/[runId]/submit', keys: PREPARE, usecase: 'run-decisions.submitErpPayRun', body: { expectedVersion: 1 }, args: [runId, { expectedVersion: 1 }] },
    { method: 'POST', path: 'runs/[runId]/approve', keys: APPROVE, usecase: 'run-decisions.approveErpPayRun', body: approval, args: [runId, approval] },
    { method: 'POST', path: 'runs/[runId]/discard', keys: [...PREPARE, ...APPROVE], usecase: 'run-decisions.discardErpPayRun', body: discard, args: [runId, discard] },
    { method: 'POST', path: 'runs/[runId]/posting', keys: ['erp_accounting.accounting_manage'], usecase: 'run-posting.postErpPayRun', args: [runId] },
    { method: 'GET', path: 'runs/[runId]/verification', keys: VIEW, usecase: 'verify.verifyErpPayRun', args: [runId] },
    { method: 'GET', path: 'runs/[runId]/comparison', keys: VIEW, usecase: 'run-views.compareErpPayRunWithLastMonth', args: [runId] },
    { method: 'GET', path: 'runs/[runId]/declaration-source', keys: VIEW, usecase: 'shared-totals.readPayRunDeclarationSource', args: [runId] },
    { method: 'GET', path: 'runs/[runId]/instructions', keys: VIEW, usecase: 'instructions.readSalaryInstructionsForPayment', args: [{ runId }] },
    { method: 'POST', path: 'runs/[runId]/instructions', keys: APPROVE, usecase: 'instructions.completeErpSalaryInstructions', args: [runId], creates: true },
    {
        method: 'POST', path: 'runs/[runId]/instructions/[instructionId]/withdrawal', keys: APPROVE, usecase: 'instructions.withdrawErpSalaryInstruction',
        body: withdrawal, args: [runId, instructionId, withdrawal],
    },
    { method: 'GET', path: 'runs/[runId]/payments', keys: VIEW, usecase: 'instruction-payments.readSalaryPayments', args: [runId] },
    { method: 'POST', path: 'runs/[runId]/payments', keys: VIEW, usecase: 'instruction-payments.registerSalaryPayments', body: payments, args: [runId, payments], creates: true },
    { method: 'GET', path: 'runs/[runId]/payslips/[employmentId]', keys: VIEW, usecase: 'payslips.getErpPayslipOfRun', args: [runId, employmentId] },
    { method: 'GET', path: 'own-payslips', keys: OWN, usecase: 'payslips.listMyPayslips', args: [] },
    { method: 'GET', path: 'own-payslips/[payslipId]', keys: OWN, usecase: 'payslips.getMyPayslip', args: [payslipId] },
    {
        method: 'GET', path: 'totals', keys: ['erp_accounting.view'], usecase: 'shared-totals.readApprovedPayrollTotals',
        query: { bookId, periodCode: '2026-07' }, args: [{ bookId, periodCode: '2026-07' }],
    },
];
export const payrollRouteName = (r: Pick<PayrollRoute, 'method' | 'path'>) => `${r.method} ${r.path}`;
export const payrollRoute = (name: string): PayrollRoute => PAYROLL_ROUTES.filter((r) => payrollRouteName(r) === name)[0];

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const handlers = new Map<string, Handler>();

/** Every payroll handler git lists, by name. */
export async function loadPayrollHandlers(): Promise<string[]> {
    for (const file of repoRelativeFiles().filter((f) => f.startsWith(PAYROLL_ROOT) && f.endsWith('/route.ts'))) {
        const at = file.slice(PAYROLL_ROOT.length, -'/route.ts'.length);
        const loaded = (await import(`@/app/api/t/[tenantSlug]/erp/hr/payroll/${at}/route`)) as Record<string, unknown>;
        for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']) {
            if (typeof loaded[method] === 'function') handlers.set(`${method} ${at}`, loaded[method] as Handler);
        }
    }
    return [...handlers.keys()].sort();
}

export interface PayrollRequest {
    readonly slug: string;
    readonly ids?: Readonly<Record<string, string>>;
    readonly body?: unknown;
    readonly query?: Readonly<Record<string, string>>;
    readonly headers?: Readonly<Record<string, string>>;
}
export async function callPayroll(r: PayrollRoute, over: PayrollRequest): Promise<Response> {
    const params: Record<string, string> = { tenantSlug: over.slug };
    const ids: Readonly<Record<string, string>> = { ...PAYROLL_IDS, ...over.ids };
    const tail = r.path.replace(/\[(\w+)\]/g, (_, p: string) => (params[p] = ids[p]));
    const body = 'body' in over ? over.body : r.body;
    const query = new URLSearchParams(over.query ?? r.query ?? {}).toString();
    const req = new NextRequest(`http://localhost/api/t/${over.slug}/erp/hr/payroll/${tail}${query ? `?${query}` : ''}`, {
        method: r.method, headers: { 'content-type': 'application/json', ...over.headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return handlers.get(payrollRouteName(r))!(req, { params: Promise.resolve(params) });
}
