/**
 * Every route handler of the payroll and benefit filings (Inflect Business
 * P24), with the keys its answer takes and a request it refuses for its
 * content alone, for the review suites that drive them all. A handler on disk
 * that is not in `FILING_ROUTES` fails `erp-declaration-review-access.test.ts`.
 */
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { session } from './erp-hr-routes';
import { repoRelativeFiles } from './repo-files';

const ROOT = 'src/app/api/t/[tenantSlug]/erp/hr/';
const MINE = /^(?:declarations|filing-attempts|official-files|benefits)(?:\/|$)|^payroll\/runs\/\[runId\]\/payments$/;

type Role = 'view' | 'manage' | 'approve' | 'payroll_prepare' | 'payroll_approve';
export type FilingKey =
    | `erp_hr.${Role}` | 'erp_accounting.view' | 'erp_accounting.accounting_manage' | 'erp.payroll_view' | 'erp.medical_view' | 'erp.bank_view' | 'erp.treasury_view';
/** One record of each kind, in one workspace. */
export interface FilingIds {
    readonly bookId: string;
    readonly periodLabel: string;
    readonly employmentId: string;
    readonly declarationId: string;
    readonly recordId: string;
    /** An attempt at НАП, and one at НОИ. */
    readonly attemptId: string;
    readonly noiAttemptId: string;
    readonly protocolId: string;
    /** An official file written from the declaration. */
    readonly fileId: string;
    readonly noiProtocolId: string;
    readonly disputeId: string;
    readonly documentId: string;
    readonly certificateId: string;
    readonly changeId: string;
    readonly mandateId: string;
    readonly runId: string;
    readonly authorityId: string;
}
export interface FilingRoute {
    readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH';
    readonly path: string;
    /** Every one of these is asked; a list inside takes any one of them. */
    readonly keys: ReadonlyArray<FilingKey | readonly FilingKey[]>;
    readonly body?: (i: FilingIds, me: string) => unknown;
    readonly query?: (i: FilingIds) => string;
    /** The same handler about НОИ's record. */
    readonly noi?: true;
}

const PAY = ['erp_hr.view', 'erp.payroll_view'] as const;
const PREPARE = ['erp.payroll_view', 'erp_hr.payroll_prepare'] as const;
const APPROVE = ['erp.payroll_view', 'erp_hr.payroll_approve'] as const;
const REGISTER = [...PAY, 'erp.bank_view', 'erp.treasury_view', 'erp_accounting.accounting_manage'] as const;
const SEE_PAYMENTS = [...PAY, 'erp.treasury_view', 'erp_accounting.view'] as const;
const SICK = ['erp_hr.view', 'erp.medical_view'] as const;
const KEEP = ['erp.medical_view', 'erp_hr.manage'] as const;
const DECIDE = ['erp.medical_view', 'erp_hr.approve'] as const;
/** The shared attempt routes let in whoever reads employment, and the attempt says which keys it takes. */
const FILE_NAP = ['erp_hr.view', ...PREPARE] as const;
const FILE_NOI = ['erp_hr.view', ...KEEP] as const;

const STALE = { expectedVersion: 999 };
const HASH = '0'.repeat(64);
const command = () => `cmd-${randomUUID()}`;
const receipt = () => ({ step: 'RECEIPT', ...STALE, incomingNumber: 'SYN-LATE', receivedAt: new Date().toISOString(), acquisition: 'PORTAL', commandId: command() });
/** Not base64, so it is refused once somebody is let in. */
const protocol = () => ({ contentBase64: '!!!!', mediaType: 'text/plain' });
const book = (i: FilingIds) => `?bookId=${i.bookId}`;
const D = 'declarations/[declarationId]';
const T = 'filing-attempts/[attemptId]';
const N = 'benefits/documents/[documentId]';
const C = 'benefits/certificates/[certificateId]';
/** Other circumstances that nobody named. */
const NO_CHANGE = { kinds: ['OTHER'], since: '2026-08-05', diedOn: null, paidLeave: null, otherText: null, logNumber: null };
/** A month nobody was ever paid for. */
const NEVER = '2025-03';

export const FILING_ROUTES: readonly FilingRoute[] = [
    { method: 'GET', path: 'declarations', keys: PAY, query: book },
    { method: 'POST', path: 'declarations', keys: PREPARE, body: (i) => ({ bookId: i.bookId, declarationKind: 'CONTRIBUTIONS', periodLabel: NEVER, commandId: command() }) },
    { method: 'GET', path: 'declarations/choices', keys: PREPARE, query: book },
    { method: 'GET', path: 'declarations/month', keys: PAY, query: (i) => `${book(i)}&declarationKind=CONTRIBUTIONS&periodLabel=${i.periodLabel}` },
    { method: 'GET', path: 'declarations/employer', keys: PAY, query: book },
    { method: 'PUT', path: 'declarations/employer', keys: PREPARE, body: (i) => ({ bookId: i.bookId, activityRow: '65', ...STALE }) },
    { method: 'GET', path: 'declarations/names/[employmentId]', keys: PAY },
    { method: 'PUT', path: 'declarations/names/[employmentId]', keys: PREPARE, body: () => ({ familyName: 'Друго', initials: 'ДР', ...STALE }) },
    { method: 'GET', path: 'declarations/disputes', keys: PAY, query: book },
    { method: 'POST', path: 'declarations/disputes', keys: PREPARE, body: (i) => ({ bookId: i.bookId, declarationKind: 'CONTRIBUTIONS', periodLabel: NEVER, openCode: 'FIGURES_DIFFER' }) },
    { method: 'POST', path: 'declarations/disputes/[disputeId]/close', keys: APPROVE, body: () => ({ ...STALE, closeCode: 'RECONCILED', note: 'Synthetic' }) },
    { method: 'GET', path: D, keys: PAY },
    { method: 'POST', path: `${D}/submit`, keys: PREPARE, body: () => STALE },
    { method: 'POST', path: `${D}/approve`, keys: APPROVE, body: () => ({ ...STALE, contentHash: HASH, acceptedWarnings: [] }) },
    { method: 'POST', path: `${D}/discard`, keys: [...PAY, ['erp_hr.payroll_prepare', 'erp_hr.payroll_approve']], body: () => ({ ...STALE, discardCode: 'PREPARED_IN_ERROR' }) },
    { method: 'POST', path: `${D}/attempts`, keys: PREPARE, body: (_, me) => ({ authorityId: 'authority-none', ownerUserId: me, commandId: command() }) },
    { method: 'GET', path: `${D}/control-sheet`, keys: PAY, query: () => '?form=D1' },
    { method: 'POST', path: `${D}/file`, keys: PREPARE, body: () => ({ form: 'D1' }) },
    { method: 'GET', path: 'official-files/[fileId]', keys: PAY },
    { method: 'GET', path: `${D}/payments`, keys: SEE_PAYMENTS },
    { method: 'POST', path: `${D}/payments`, keys: REGISTER, body: () => ({ payeeId: 'payee-none', commandId: command() }) },
    { method: 'GET', path: `${D}/records/[recordId]`, keys: PAY },
    { method: 'POST', path: 'filing-attempts/handoff', keys: FILE_NAP, body: (i) => ({ attempts: [{ attemptId: i.attemptId, ...STALE }], commandId: command() }) },
    { method: 'POST', path: `${T}/steps`, keys: FILE_NAP, body: receipt },
    { method: 'POST', path: `${T}/protocols`, keys: FILE_NAP, body: protocol },
    { method: 'GET', path: `${T}/protocols/[protocolId]`, keys: FILE_NAP },
    { method: 'POST', path: 'filing-attempts/handoff', noi: true, keys: FILE_NOI, body: (i) => ({ attempts: [{ attemptId: i.noiAttemptId, ...STALE }], commandId: command() }) },
    { method: 'POST', path: `${T}/steps`, noi: true, keys: FILE_NOI, body: receipt },
    { method: 'POST', path: `${T}/protocols`, noi: true, keys: FILE_NOI, body: protocol },
    { method: 'GET', path: `${T}/protocols/[protocolId]`, noi: true, keys: FILE_NOI },
    { method: 'GET', path: 'benefits/documents', keys: SICK },
    {
        method: 'POST', path: 'benefits/documents', keys: KEEP,
        body: (i) => ({
            employmentId: i.employmentId, presentedOn: '2020-01-02', commandId: command(),
            details: { form: 'SICK_NOTE', number: 'E20200000001', reason: 'GENERAL_SICKNESS', issuedOn: '2020-01-01', leaveFrom: '2020-01-05', leaveTo: '2020-01-01', continuation: 'FIRST', continuesNumber: null, logNumber: 'IN-0' },
        }),
    },
    { method: 'GET', path: N, keys: SICK },
    { method: 'PATCH', path: N, keys: KEEP, body: () => ({ ...STALE, presentedOn: '2026-08-03' }) },
    { method: 'POST', path: `${N}/hold`, keys: KEEP, body: () => ({ ...STALE, reference: 'SYN-HOLD' }) },
    { method: 'POST', path: `${N}/release`, keys: KEEP, body: () => STALE },
    { method: 'POST', path: `${N}/withdrawal`, keys: KEEP, body: () => ({ ...STALE, code: 'RECORDED_IN_ERROR' }) },
    { method: 'POST', path: `${N}/certificates`, keys: KEEP, body: () => ({ ...STALE, commandId: command() }) },
    { method: 'POST', path: `${N}/changes`, keys: KEEP, body: () => ({ receivedOn: '2026-08-05', details: NO_CHANGE, commandId: command() }) },
    { method: 'POST', path: `${N}/changes/[changeId]/certificates`, keys: KEEP, body: () => ({ ...STALE, commandId: command() }) },
    { method: 'POST', path: `${N}/changes/[changeId]/withdrawal`, keys: KEEP, body: () => STALE },
    { method: 'GET', path: 'benefits/log', keys: SICK, query: (i) => `${book(i)}&year=2026` },
    { method: 'GET', path: 'benefits/log/export', keys: SICK, query: (i) => `${book(i)}&year=2026` },
    { method: 'GET', path: 'benefits/certificates', keys: SICK },
    { method: 'GET', path: C, keys: SICK },
    { method: 'POST', path: `${C}/submit`, keys: KEEP, body: () => STALE },
    { method: 'POST', path: `${C}/approve`, keys: DECIDE, body: () => ({ ...STALE, contentHash: HASH, acceptedWarnings: [] }) },
    { method: 'POST', path: `${C}/discard`, keys: ['erp.medical_view', ['erp_hr.manage', 'erp_hr.approve']], body: () => ({ ...STALE, code: 'PREPARED_IN_ERROR' }) },
    { method: 'GET', path: `${C}/content`, keys: SICK },
    { method: 'GET', path: `${C}/control-sheet`, keys: SICK },
    { method: 'GET', path: `${C}/file`, keys: SICK },
    { method: 'POST', path: `${C}/file`, keys: SICK },
    { method: 'GET', path: `${C}/attempts`, keys: KEEP },
    { method: 'POST', path: `${C}/attempts`, keys: KEEP, body: () => ({ mandateId: 'mandate-none', commandId: command() }) },
    { method: 'GET', path: 'benefits/employments/[employmentId]/details', keys: SICK },
    {
        method: 'PUT', path: 'benefits/employments/[employmentId]/details', keys: KEEP,
        body: () => ({ ...STALE, address: '2 Synthetic Street', postcode: '1000', city: 'Sofia', municipality: 'Sofia', district: 'Sofia city', phone: null, contactEmail: null, insuredCode: '01' }),
    },
    { method: 'GET', path: 'benefits/mandates', keys: SICK, query: book },
    {
        method: 'POST', path: 'benefits/mandates', keys: KEEP,
        body: (i) => ({ bookId: i.bookId, signerUserId: 'user-none', evidenceReference: 'SYN', evidenceSha256: HASH, validFrom: '2026-01-01', commandId: command() }),
    },
    { method: 'POST', path: 'benefits/mandates/[mandateId]/activation', keys: DECIDE, body: () => STALE },
    { method: 'POST', path: 'benefits/mandates/[mandateId]/revocation', keys: KEEP, body: () => ({ ...STALE, code: 'REPLACED' }) },
    { method: 'GET', path: 'payroll/runs/[runId]/payments', keys: SEE_PAYMENTS },
    { method: 'POST', path: 'payroll/runs/[runId]/payments', keys: REGISTER, body: () => ({ instructionKeys: ['none'], commandId: command() }) },
];
const handlerName = (r: Pick<FilingRoute, 'method' | 'path'>) => `${r.method} ${r.path}`;
export const filingRouteName = (r: FilingRoute) => `${handlerName(r)}${r.noi ? ' (НОИ)' : ''}`;
export const filingRoute = (name: string): FilingRoute => FILING_ROUTES.filter((r) => filingRouteName(r) === name)[0];
export const listedHandlers = () => [...new Set(FILING_ROUTES.map(handlerName))].sort();

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const handlers = new Map<string, Handler>();

/** Every handler of the filings git lists, by name. */
export async function loadFilingHandlers(): Promise<string[]> {
    for (const file of repoRelativeFiles().filter((f) => f.startsWith(ROOT) && f.endsWith('/route.ts'))) {
        const at = file.slice(ROOT.length, -'/route.ts'.length);
        if (!MINE.test(at)) continue;
        const loaded = (await import(`@/app/api/t/[tenantSlug]/erp/hr/${at}/route`)) as Record<string, unknown>;
        for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']) {
            if (typeof loaded[method] === 'function') handlers.set(`${method} ${at}`, loaded[method] as Handler);
        }
    }
    return [...handlers.keys()].sort();
}

export interface FilingAnswer {
    readonly status: number;
    /** `200`, or `409 ERP_…`. */
    readonly said: string;
    readonly text: string;
    readonly headers: Headers;
}
/** Ask one route as somebody, about these records. The suite mocks `getSessionOrThrow` to read `session`. */
export async function askFiling(
    as: string, slug: string, r: FilingRoute, ids: FilingIds, over: { readonly headers?: Readonly<Record<string, string>>; readonly body?: unknown } = {},
): Promise<FilingAnswer> {
    Object.assign(session, { userId: as, tenantId: slug });
    const params: Record<string, string> = { tenantSlug: slug };
    const named: Record<string, string> = { ...ids, ...(r.noi ? { attemptId: ids.noiAttemptId, protocolId: ids.noiProtocolId } : {}) };
    const tail = r.path.replace(/\[(\w+)\]/g, (_, p: string) => (params[p] = named[p]));
    const body = 'body' in over ? over.body : r.body?.(ids, as);
    const res = await handlers.get(handlerName(r))!(new NextRequest(`http://localhost/api/t/${slug}/erp/hr/${tail}${r.query?.(ids) ?? ''}`, {
        method: r.method, headers: { 'content-type': 'application/json', ...over.headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), { params: Promise.resolve(params) });
    const text = await res.text();
    const reason = res.headers.get('content-type')?.includes('json')
        ? (JSON.parse(text || '{}') as { error?: { details?: { reason?: string } } }).error?.details?.reason : undefined;
    // The request's own random id spells a planted amount now and then ("…1fd143556e"), and is nobody's data.
    const id = res.headers.get('x-request-id');
    return { status: res.status, said: `${res.status} ${reason ?? ''}`.trim(), text: id ? text.replaceAll(id, '') : text, headers: res.headers };
}
