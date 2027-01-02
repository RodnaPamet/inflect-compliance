/**
 * Every route handler of the employment records (Inflect Business P22), with
 * the key it asks and a request it refuses for its content alone, for the
 * review suites that drive them all. A handler on disk that is not in
 * `ROUTES` fails `erp-hr-review-access.test.ts`.
 */
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import type { PrismaClient } from '@prisma/client';
import { isValidEgn } from '@/lib/erp/hr/identifiers';
import { todayPlus, workingDayFrom, type HrWorkspace } from './erp-hr-fixtures';
import { repoRelativeFiles } from './repo-files';

export const ROOT = 'src/app/api/t/[tenantSlug]/erp/hr/';
export const command = () => `cmd-${randomUUID()}`;
export const randomId = () => `c${randomUUID().replace(/-/g, '').slice(0, 24)}`;

export function egnOf(serial: number): string {
    const base = `850715${String(serial).padStart(3, '0')}`;
    for (let c = 0; c < 10; c += 1) if (isValidEgn(`${base}${c}`)) return `${base}${c}`;
    return '';
}

/** One record of each kind, all about one person. */
export interface Ids {
    employmentId: string;
    eventId: string;
    submissionId: string;
    shiftId: string;
    absenceId: string;
    taskId: string;
    bookId: string;
    employeeId: string;
}
export type Key = 'view' | 'manage' | 'approve' | 'team_view';
export type Extra = 'payroll' | 'medical';
export interface Route {
    readonly method: 'GET' | 'POST' | 'PUT';
    /** The folder under `erp/hr/`. */
    readonly path: string;
    readonly key: Key;
    /** The restricted key the request below also needs. */
    readonly extra?: Extra;
    readonly query?: (w: Ids) => string;
    /** Valid, and refused for its content (`REACH`), so the matrix leaves the records as they were. */
    readonly body?: (w: Ids) => unknown;
}

export const STALE = { expectedVersion: 999 };
export const terms = (over: Record<string, unknown> = {}) => ({
    signedOn: todayPlus(-1), effectiveFrom: todayPlus(5), positionTitle: 'Warehouse clerk', occupationCode: '43212005',
    contractBasis: 'INDEFINITE', workDays: [1, 2, 3, 4, 5], dailyMinutes: 480, startMinute: 540, breakMinutes: 60, annualLeaveDays: 20, ...over,
});
export const PERIOD = todayPlus(0).slice(0, 7);
/** Long before anybody here was employed. */
export const LONG_AGO = '2020-01-06';

export const E = 'employments/[employmentId]';
export const ROUTES: readonly Route[] = [
    { method: 'GET', path: 'employers', key: 'manage' },
    { method: 'GET', path: 'people', key: 'manage' },
    { method: 'GET', path: 'employments', key: 'view' },
    {
        method: 'POST', path: 'employments', key: 'manage', extra: 'payroll',
        body: (w) => ({
            bookId: w.bookId, employeeId: w.employeeId, contract: terms({ baseSalary: '1850.00', salaryCurrency: 'EUR' }),
            profile: 'PRIVATE_SECTOR_LABOUR_CONTRACT', createKey: command(),
        }),
    },
    { method: 'GET', path: E, key: 'view' },
    { method: 'POST', path: `${E}/account`, key: 'manage', body: () => ({ accountUserId: null, ...STALE }) },
    { method: 'POST', path: `${E}/cancel`, key: 'manage', body: () => STALE },
    {
        method: 'POST', path: `${E}/contracts`, key: 'manage', extra: 'payroll',
        body: () => ({ changeKind: 'AMENDMENT', terms: terms({ baseSalary: '1990.00', salaryCurrency: 'EUR' }), commandId: command(), ...STALE }),
    },
    { method: 'POST', path: `${E}/end`, key: 'manage', body: () => STALE },
    { method: 'GET', path: `${E}/leave`, key: 'view' },
    { method: 'POST', path: `${E}/leave`, key: 'manage', body: () => ({ openingDays: 3, asOf: LONG_AGO }) },
    { method: 'GET', path: `${E}/leave/statements`, key: 'view' },
    {
        method: 'POST', path: `${E}/leave/statements`, key: 'manage',
        body: () => ({ statement: 'OPENING_YEARS', years: [{ year: 2019, days: 1 }], evidence: 'SYN-LEAVE', expectedNo: 0 }),
    },
    { method: 'GET', path: `${E}/pay`, key: 'view', extra: 'payroll' },
    { method: 'POST', path: `${E}/restrict`, key: 'manage', body: () => STALE },
    { method: 'POST', path: `${E}/start`, key: 'manage', body: () => ({ actualStartOn: todayPlus(-1), ...STALE }) },
    { method: 'GET', path: `${E}/statutory`, key: 'view', extra: 'payroll' },
    {
        method: 'PUT', path: `${E}/statutory`, key: 'manage', extra: 'payroll',
        body: () => ({ statutoryName: 'Друго Измислено Лице', identifierKind: 'EGN', personalIdentifier: egnOf(77), ...STALE }),
    },
    { method: 'GET', path: `${E}/steps`, key: 'view' },
    { method: 'POST', path: `${E}/steps/[taskId]/complete`, key: 'manage' },
    {
        method: 'POST', path: `${E}/termination`, key: 'manage',
        body: () => ({ occurredOn: todayPlus(0), effectiveOn: todayPlus(3), terminationGround: 'MUTUAL_AGREEMENT', ...STALE }),
    },
    { method: 'GET', path: 'events', key: 'view' },
    { method: 'POST', path: 'events/[eventId]/cancel', key: 'manage', body: () => STALE },
    { method: 'POST', path: 'events/[eventId]/escalation', key: 'manage', body: () => ({ escalationReference: 'CASE-1', ...STALE }) },
    {
        method: 'POST', path: 'events/[eventId]/prescription', key: 'manage',
        body: () => ({ prescriptionNumber: 'ПАМ-1', prescriptionOn: todayPlus(0), ...STALE }),
    },
    { method: 'POST', path: 'events/[eventId]/submissions', key: 'manage', body: () => ({}) },
    { method: 'POST', path: 'submissions/[submissionId]/approval', key: 'approve', body: () => STALE },
    { method: 'POST', path: 'submissions/[submissionId]/file', key: 'manage', extra: 'payroll', body: () => ({}) },
    { method: 'GET', path: 'submissions/[submissionId]/payload', key: 'view', extra: 'payroll' },
    { method: 'POST', path: 'submissions/[submissionId]/steps', key: 'manage', body: () => ({ step: 'VALIDATE', ...STALE }) },
    { method: 'GET', path: 'shifts', key: 'view', query: (w) => `?employmentId=${w.employmentId}` },
    {
        method: 'POST', path: 'shifts', key: 'manage',
        body: (w) => ({ employmentId: w.employmentId, shiftKind: 'WORKED', workedOn: LONG_AGO, startMinute: 540, endMinute: 1080, breakMinutes: 60, commandId: command() }),
    },
    { method: 'POST', path: 'shifts/plan', key: 'manage', body: (w) => ({ employmentId: w.employmentId, from: LONG_AGO, to: LONG_AGO, commandId: command() }) },
    { method: 'POST', path: 'shifts/approvals', key: 'approve', body: (w) => ({ shiftIds: [w.shiftId] }) },
    { method: 'POST', path: 'shifts/confirmations', key: 'manage', body: (w) => ({ shiftIds: [w.shiftId] }) },
    { method: 'POST', path: 'shifts/[shiftId]/void', key: 'manage', body: () => STALE },
    {
        method: 'POST', path: 'shifts/[shiftId]/overtime-case', key: 'manage',
        body: () => ({ overtimeCase: 5, orderNumber: 'SYN-1', orderedOn: LONG_AGO, person: 'NOT_PROTECTED', agreedOn: null, restDayOn: null, expectedNo: 0 }),
    },
    { method: 'GET', path: 'months', key: 'view', query: (w) => `?bookId=${w.bookId}` },
    { method: 'GET', path: 'months/[period]', key: 'view', query: (w) => `?bookId=${w.bookId}` },
    {
        method: 'POST', path: 'months/[period]/approval', key: 'approve',
        body: (w) => ({ bookId: w.bookId, expectedRevision: 0, contentHash: '0'.repeat(64) }),
    },
    { method: 'POST', path: 'months/[period]/reopen', key: 'approve', body: (w) => ({ bookId: w.bookId, reopenCause: 'LATE_TIME_ENTRY', ...STALE }) },
    { method: 'GET', path: 'months/[period]/overtime', key: 'view', query: (w) => `?bookId=${w.bookId}` },
    {
        method: 'POST', path: 'months/[period]/overtime/[employmentId]', key: 'approve',
        body: () => ({ findingsHash: '0'.repeat(64), reason: 'Urgent repair', expectedNo: 0 }),
    },
    { method: 'GET', path: 'absences', key: 'view', query: (w) => `?employmentId=${w.employmentId}` },
    {
        method: 'POST', path: 'absences', key: 'manage', extra: 'medical',
        body: (w) => ({ employmentId: w.employmentId, absenceKind: 'SICKNESS', startsOn: LONG_AGO, endsOn: LONG_AGO, commandId: command() }),
    },
    { method: 'POST', path: 'absences/[absenceId]/cancel', key: 'team_view', body: () => STALE },
    { method: 'POST', path: 'absences/[absenceId]/decision', key: 'team_view', body: () => ({ approve: true, ...STALE }) },
    { method: 'GET', path: 'absences/[absenceId]/medical', key: 'view', extra: 'medical' },
    { method: 'PUT', path: 'absences/[absenceId]/medical', key: 'manage', extra: 'medical', body: () => ({ medicalNote: 'other', ...STALE }) },
    { method: 'GET', path: 'availability', key: 'team_view', query: () => `?from=${todayPlus(0)}&to=${todayPlus(5)}` },
    { method: 'GET', path: 'my/leave', key: 'team_view' },
    { method: 'POST', path: 'my/leave', key: 'team_view', body: () => ({ absenceKind: 'PAID_LEAVE', startsOn: LONG_AGO, endsOn: LONG_AGO, commandId: command() }) },
];
export const nameOf = (r: Route) => `${r.method} ${r.path}`;
export const CANCEL = 'POST absences/[absenceId]/cancel';

/** What an owner holding every key hears for each write below; every read is a 200. */
export const REACH: Readonly<Record<string, string>> = {
    'POST absences': '409 ERP_HR_ABSENCE_OUTSIDE_EMPLOYMENT',
    'POST absences/[absenceId]/cancel': '409 ERP_STALE_VERSION',
    'POST absences/[absenceId]/decision': '403 ERP_HR_SELF_DECISION',
    'POST employments': '409 ERP_HR_EMPLOYMENT_LIVE',
    'POST employments/[employmentId]/account': '409 ERP_STALE_VERSION',
    'POST employments/[employmentId]/cancel': '409 ERP_STALE_VERSION',
    'POST employments/[employmentId]/contracts': '409 ERP_STALE_VERSION',
    'POST employments/[employmentId]/end': '409 ERP_STALE_VERSION',
    'POST employments/[employmentId]/leave': '409 ERP_HR_OPENING_DAY',
    'POST employments/[employmentId]/leave/statements': '409 ERP_LABOUR_NO_OPENING',
    'POST employments/[employmentId]/restrict': '409 ERP_STALE_VERSION',
    'POST employments/[employmentId]/start': '409 ERP_STALE_VERSION',
    'POST employments/[employmentId]/steps/[taskId]/complete': '200',
    'POST employments/[employmentId]/termination': '409 ERP_STALE_VERSION',
    'POST events/[eventId]/cancel': '409 ERP_STALE_VERSION',
    'POST events/[eventId]/escalation': '409 ERP_STALE_VERSION',
    'POST events/[eventId]/prescription': '409 ERP_STALE_VERSION',
    'POST events/[eventId]/submissions': '201',
    'POST months/[period]/approval': '409 ERP_HR_MONTH_BLOCKED',
    'POST months/[period]/overtime/[employmentId]': '409 ERP_LABOUR_NOTHING_TO_ANSWER',
    'POST months/[period]/reopen': '409 ERP_HR_MONTH_NOT_APPROVED',
    'POST my/leave': '404 ERP_HR_NO_LINKED_EMPLOYMENT',
    'POST shifts': '409 ERP_HR_SHIFT_BEFORE_REGISTERED_START',
    'POST shifts/[shiftId]/overtime-case': '409 ERP_LABOUR_NO_OVERTIME',
    'POST shifts/[shiftId]/void': '409 ERP_STALE_VERSION',
    'POST shifts/approvals': '200',
    'POST shifts/confirmations': '200',
    'POST shifts/plan': '409 ERP_HR_SHIFT_BEFORE_REGISTERED_START',
    'POST submissions/[submissionId]/approval': '409 ERP_STALE_VERSION',
    'POST submissions/[submissionId]/file': '409 ERP_REGISTER_RECORD_NOT_APPROVED',
    'POST submissions/[submissionId]/steps': '409 ERP_STALE_VERSION',
    'PUT absences/[absenceId]/medical': '409 ERP_STALE_VERSION',
    'PUT employments/[employmentId]/statutory': '409 ERP_STALE_VERSION',
};

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
export const handlers = new Map<string, Handler>();

/** Areas whose own suites ask every handler: payroll in `erp-payroll-routes.ts`, benefits in `erp-benefits-documents`, declarations and official files in `erp-declaration-handlers`. */
export const SWEPT_APART = ['payroll', 'benefits', 'declarations', 'filing-attempts', 'official-files', 'year-end'] as const;
/** Every handler git lists under the module's employment routes, those apart. */
export async function loadHandlers(): Promise<string[]> {
    const found: string[] = [];
    for (const file of repoRelativeFiles().filter((f) => f.startsWith(ROOT) && !SWEPT_APART.some((a) => f.startsWith(`${ROOT}${a}/`)) && f.endsWith('/route.ts'))) {
        const at = file.slice(ROOT.length, -'/route.ts'.length);
        const mod = (await import(`@/app/api/t/[tenantSlug]/erp/hr/${at}/route`)) as Record<string, unknown>;
        for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']) {
            if (typeof mod[method] !== 'function') continue;
            found.push(`${method} ${at}`);
            handlers.set(`${method} ${at}`, mod[method] as Handler);
        }
    }
    return found.sort();
}

export interface Answer {
    status: number;
    reason: string | undefined;
    text: string;
}
/** Who the mocked session names; each suite mocks `getSessionOrThrow` to read it. */
export const session = { userId: '', tenantId: '' };
export async function call(as: string, at: HrWorkspace, r: Route, ids: Ids, over: { bearer?: string; body?: unknown; query?: string } = {}): Promise<Answer> {
    Object.assign(session, { userId: as, tenantId: at.tenantId });
    const params: Record<string, string> = { tenantSlug: at.tenantId };
    const tail = r.path.replace(/\[(\w+)\]/g, (_, p: string) => (params[p] = p === 'period' ? PERIOD : ids[p as keyof Ids]));
    const headers = new Headers({ 'content-type': 'application/json' });
    if (over.bearer) headers.set('authorization', `Bearer ${over.bearer}`);
    const body = 'body' in over ? over.body : r.body?.(ids);
    const req = new NextRequest(`http://localhost/api/t/${at.tenantId}/erp/hr/${tail}${over.query ?? r.query?.(ids) ?? ''}`, {
        method: r.method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const res = await handlers.get(nameOf(r))!(req, { params: Promise.resolve(params) });
    const text = await res.text();
    const json = JSON.parse(text || '{}') as { error?: { details?: { reason?: string } } };
    return { status: res.status, reason: json.error?.details?.reason, text };
}
export const route = (name: string): Route => ROUTES.find((r) => nameOf(r) === name)!;
/** The answer without what differs from one request to the next. */
export const bare = (a: Answer, ...ids: string[]) =>
    ids.reduce((t, id) => t.split(id).join('<id>'), `${a.status} ${a.text}`).replace(/"requestId":"[^"]*"/g, '"requestId":"-"');

/** An employment with a register record, a shift, a sickness and steps, all made by its owner through the API. */
export async function world(prisma: PrismaClient, at: HrWorkspace, owner: string, fullName: string, serial: number, account: string | null = null): Promise<Ids> {
    const employeeId = await at.addEmployee(fullName);
    const e = await at.employ({ employeeId, startOn: todayPlus(-30), accountUserId: account });
    const s = await prisma.erpEmploymentSubmission.findFirstOrThrow({ where: { employmentId: e.id } });
    const ids: Ids = { employmentId: e.id, eventId: s.eventId, submissionId: s.id, shiftId: '', absenceId: '', taskId: '', bookId: at.bookId, employeeId };
    const made = async (name: string, body: unknown) => {
        const a = await call(owner, at, route(name), ids, { body });
        if (a.status >= 300) throw new Error(`${name}: ${a.status} ${a.text}`);
        return JSON.parse(a.text) as Record<string, unknown>;
    };
    await made(`PUT ${E}/statutory`, {
        statutoryName: `Измислен ${serial}`, identifierKind: 'EGN', personalIdentifier: egnOf(serial), bankIban: 'BG80BNBG96611020345678',
    });
    const day = workingDayFrom(todayPlus(-7), -1);
    await made('POST shifts', { employmentId: e.id, shiftKind: 'WORKED', workedOn: day, startMinute: 540, endMinute: 1080, breakMinutes: 60, commandId: command() });
    const sick = workingDayFrom(todayPlus(1));
    await made('POST absences', {
        employmentId: e.id, absenceKind: 'SICKNESS', startsOn: sick, endsOn: sick, commandId: command(),
        medicalCertificateRef: `CERT-${serial}`, medicalNote: `MEDNOTE ${serial}`,
    });
    const version = (await prisma.erpEmployment.findUniqueOrThrow({ where: { id: e.id } })).version;
    await made(`POST ${E}/termination`, { occurredOn: todayPlus(0), effectiveOn: todayPlus(20), terminationGround: 'MUTUAL_AGREEMENT', expectedVersion: version });
    ids.shiftId = (await prisma.erpShift.findFirstOrThrow({ where: { employmentId: e.id } })).id;
    ids.absenceId = (await prisma.erpAbsence.findFirstOrThrow({ where: { employmentId: e.id } })).id;
    ids.taskId = (await prisma.task.findFirstOrThrow({ where: { tenantId: at.tenantId, createKey: { endsWith: ':LAST_TIME' }, links: { some: { entityId: e.id } } } })).id;
    return ids;
}
