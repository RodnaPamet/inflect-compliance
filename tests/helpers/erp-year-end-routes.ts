/**
 * Every route handler of payroll's year end (Inflect Business P32.3), with a
 * request it admits or refuses for its content alone, and what it then says to
 * somebody who holds every key. A handler on disk that is not here fails
 * `erp-year-end.test.ts`.
 */
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { session } from './erp-hr-routes';
import { repoRelativeFiles } from './repo-files';

const ROOT = 'src/app/api/t/[tenantSlug]/erp/hr/year-end/';
export interface YearIds { readonly bookId: string; readonly employeeId: string; readonly settlementId: string; readonly statementId: string }
export interface YearRoute {
    readonly method: 'GET' | 'POST';
    readonly path: string;
    readonly answers: string;
    readonly query?: true;
    readonly body?: (i: YearIds) => unknown;
}
const STALE = { expectedVersion: 999 };
const HASH = '0'.repeat(64);
const S = 'settlements/[settlementId]';
const T = 'statements/[statementId]';
const facts = {
    firstName: 'Синтетична', middleName: '', familyName: 'Никоя', mainEmployer: false, statementReference: 'SYN', debts: null, debtsPaperOn: null, capacity: null, insurance: null, lifeHealth: null, retirement: null, donations: null,
    children: null, disabledChildren: null, otherEmployers: [], untaxed: [], typedReliefs: null, sickPay: null, rounding: null,
};

export const YEAR_ROUTES: readonly YearRoute[] = [
    { method: 'GET', path: 'overview', query: true, answers: '200' },
    { method: 'GET', path: 'people/[employeeId]', query: true, answers: '200' },
    { method: 'POST', path: 'settlements', answers: '409 ERP_YEAR_BLOCKED', body: (i) => ({ bookId: i.bookId, taxYear: 2026, employeeId: i.employeeId, facts, commandId: randomUUID() }) },
    { method: 'GET', path: S, answers: '200' },
    { method: 'POST', path: `${S}/approve`, answers: '403 ERP_YEAR_SAME_PERSON', body: () => ({ ...STALE, contentHash: HASH, acceptedWarnings: [] }) },
    { method: 'POST', path: `${S}/discard`, answers: '409 ERP_STALE_VERSION', body: () => ({ ...STALE, discardCode: 'OTHER' }) },
    { method: 'POST', path: `${S}/difference`, answers: '409 ERP_STALE_VERSION', body: () => ({ ...STALE, movedMinor: 0, movedOn: null, reference: 'SYN' }) },
    { method: 'GET', path: `${S}/certificate`, answers: '200' },
    { method: 'POST', path: 'statements', answers: '409 ERP_YEAR_FORM_NOT_PUBLISHED', body: (i) => ({ bookId: i.bookId, taxYear: 2027, commandId: randomUUID() }) },
    { method: 'GET', path: T, answers: '200' },
    { method: 'POST', path: `${T}/approve`, answers: '403 ERP_YEAR_SAME_PERSON', body: () => ({ ...STALE, contentHash: HASH, acceptedWarnings: [] }) },
    { method: 'POST', path: `${T}/discard`, answers: '409 ERP_STALE_VERSION', body: () => ({ ...STALE, discardCode: 'OTHER' }) },
    { method: 'POST', path: `${T}/result`, answers: '409 ERP_STALE_VERSION', body: () => ({ ...STALE, result: 'ACCEPTED', reference: 'SYN', resultOn: '2027-01-20' }) },
    { method: 'POST', path: `${T}/file`, answers: '200' },
];
export const yearRouteName = (r: Pick<YearRoute, 'method' | 'path'>) => `${r.method} ${r.path}`;

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const handlers = new Map<string, Handler>();

export async function loadYearHandlers(): Promise<string[]> {
    for (const file of repoRelativeFiles().filter((f) => f.startsWith(ROOT) && f.endsWith('/route.ts'))) {
        const at = file.slice(ROOT.length, -'/route.ts'.length);
        const loaded = (await import(`@/app/api/t/[tenantSlug]/erp/hr/year-end/${at}/route`)) as Record<string, unknown>;
        for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']) if (typeof loaded[method] === 'function') handlers.set(`${method} ${at}`, loaded[method] as Handler);
    }
    return [...handlers.keys()].sort();
}

/** Ask one route as somebody. The suite mocks `getSessionOrThrow` to read `session`. */
export async function askYear(as: string, slug: string, r: YearRoute, ids: YearIds, headers: Readonly<Record<string, string>> = {}): Promise<{ status: number; said: string }> {
    Object.assign(session, { userId: as, tenantId: slug });
    const params: Record<string, string> = { tenantSlug: slug };
    const tail = r.path.replace(/\[(\w+)\]/g, (_, p: string) => (params[p] = ids[p as keyof YearIds]));
    const body = r.body?.(ids);
    const res = await handlers.get(yearRouteName(r))!(new NextRequest(`http://localhost/api/t/${slug}/erp/hr/year-end/${tail}${r.query ? `?bookId=${ids.bookId}&taxYear=2026` : ''}`, {
        method: r.method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), { params: Promise.resolve(params) });
    const json = res.headers.get('content-type')?.includes('json') ? (JSON.parse((await res.text()) || '{}') as { error?: { details?: { reason?: string } } }) : {};
    return { status: res.status, said: `${res.status} ${json.error?.details?.reason ?? ''}`.trim() };
}
