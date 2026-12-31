/**
 * CRM's seller API (Inflect Business P03.2): the ROUTES. The usecases' own
 * gates, scoping and records are proved against the database in
 * `tests/integration/crm-records.test.ts`, `crm-intake.test.ts` and
 * `crm-search.test.ts`; this file proves what only the route decides:
 *
 *   • each handler asks its CRM key before the usecase runs, so a caller
 *     without it gets a 403 (and the hash-chained AUTHZ_DENIED row
 *     `requirePermission` writes), never the usecase's answer;
 *   • every body is strict: a body naming a workspace, a source or a creator is
 *     a 400 and reaches no usecase;
 *   • a lead's `Idempotency-Key` header is its submission key, and a replay
 *     answers 200 where a new lead answers 201.
 */

import { strictMock } from '../../helpers/strict-mock';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const getTenantCtxMock = jest.fn<any, [unknown, unknown]>();
jest.mock('@/app-layer/context', () => ({
    getTenantCtx: (params: unknown, req: unknown) => getTenantCtxMock(params, req),
}));
jest.mock('@/lib/audit', () =>
    // strictMock, not a bare subset: an export this factory leaves out names
    // itself when reached, rather than resolving to undefined.
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntryOrQueue: jest.fn(async () => ({ recorded: 'chain' as const, auditId: 'audit-x' })),
        appendAuditEntry: jest.fn(async () => ({ id: 'audit-x', entryHash: 'hash-x', previousHash: null })),
    }),
);

const calls: { name: string; args: unknown[] }[] = [];
function stub(name: string, result: unknown = { ok: true }) {
    return jest.fn(async (...args: unknown[]) => {
        calls.push({ name, args });
        return typeof result === 'function' ? (result as (...a: unknown[]) => unknown)(...args) : result;
    });
}
jest.mock('@/app-layer/usecases/crm/accounts', () => ({
    listCrmAccounts: stub('listCrmAccounts', { items: [], nextCursor: null }),
    createCrmAccount: stub('createCrmAccount'),
    getCrmAccount: stub('getCrmAccount'),
    updateCrmAccount: stub('updateCrmAccount'),
    addCrmIdentifier: stub('addCrmIdentifier'),
    verifyCrmIdentifier: stub('verifyCrmIdentifier'),
    linkCrmPersonToAccount: stub('linkCrmPersonToAccount'),
}));
jest.mock('@/app-layer/usecases/crm/people', () => ({
    listCrmPeople: stub('listCrmPeople', { items: [], nextCursor: null }),
    createCrmPerson: stub('createCrmPerson'),
    getCrmPerson: stub('getCrmPerson'),
    updateCrmPerson: stub('updateCrmPerson'),
}));
jest.mock('@/app-layer/usecases/crm/leads', () => ({
    ...jest.requireActual('@/app-layer/usecases/crm/leads'),
    listCrmLeads: stub('listCrmLeads', { items: [], nextCursor: null }),
    createCrmLead: stub('createCrmLead', (_ctx: unknown, input: { submissionKey?: string }) => ({
        lead: { id: 'lead-1' },
        replayed: input.submissionKey === 'seen-before',
    })),
    getCrmLead: stub('getCrmLead'),
    assignCrmLead: stub('assignCrmLead'),
    qualifyCrmLead: stub('qualifyCrmLead'),
    disqualifyCrmLead: stub('disqualifyCrmLead'),
    convertCrmLead: stub('convertCrmLead'),
    suggestCrmLeadMatches: stub('suggestCrmLeadMatches', { accounts: [], people: [] }),
}));
jest.mock('@/app-layer/usecases/crm/timeline', () => ({
    listCrmTimeline: stub('listCrmTimeline', { items: [], nextCursor: null }),
    addCrmNote: stub('addCrmNote', { id: 'note-1' }),
}));
jest.mock('@/app-layer/usecases/crm/search', () => ({ searchCrm: stub('searchCrm'), quickSearchCrm: stub('quickSearchCrm', { hits: [], meta: {} }) }));
jest.mock('@/app-layer/usecases/crm/consent', () => ({
    recordCrmConsentWithdrawal: stub('recordCrmConsentWithdrawal', { id: 'c-1' }),
    readCrmConsentEligibility: stub('readCrmConsentEligibility', { eligible: false }),
}));
jest.mock('@/app-layer/usecases/crm/intake-forms', () => ({
    listCrmIntakeForms: stub('listCrmIntakeForms', []),
    createCrmIntakeForm: stub('createCrmIntakeForm'),
    getCrmIntakeForm: stub('getCrmIntakeForm'),
    publishCrmIntakeForm: stub('publishCrmIntakeForm'),
    setCrmIntakeFormStatus: stub('setCrmIntakeFormStatus'),
}));

import { NextRequest } from 'next/server';
import { getPermissionsForRole } from '@/lib/permissions';
import * as accounts from '@/app/api/t/[tenantSlug]/crm/accounts/route';
import * as account from '@/app/api/t/[tenantSlug]/crm/accounts/[accountId]/route';
import * as identifiers from '@/app/api/t/[tenantSlug]/crm/accounts/[accountId]/identifiers/route';
import * as accountPeople from '@/app/api/t/[tenantSlug]/crm/accounts/[accountId]/people/route';
import * as accountTimeline from '@/app/api/t/[tenantSlug]/crm/accounts/[accountId]/timeline/route';
import * as verify from '@/app/api/t/[tenantSlug]/crm/identifiers/[identifierId]/verify/route';
import * as people from '@/app/api/t/[tenantSlug]/crm/people/route';
import * as person from '@/app/api/t/[tenantSlug]/crm/people/[personId]/route';
import * as personTimeline from '@/app/api/t/[tenantSlug]/crm/people/[personId]/timeline/route';
import * as leads from '@/app/api/t/[tenantSlug]/crm/leads/route';
import * as lead from '@/app/api/t/[tenantSlug]/crm/leads/[leadId]/route';
import * as assign from '@/app/api/t/[tenantSlug]/crm/leads/[leadId]/assign/route';
import * as qualify from '@/app/api/t/[tenantSlug]/crm/leads/[leadId]/qualify/route';
import * as disqualify from '@/app/api/t/[tenantSlug]/crm/leads/[leadId]/disqualify/route';
import * as convert from '@/app/api/t/[tenantSlug]/crm/leads/[leadId]/convert/route';
import * as matches from '@/app/api/t/[tenantSlug]/crm/leads/[leadId]/matches/route';
import * as leadTimeline from '@/app/api/t/[tenantSlug]/crm/leads/[leadId]/timeline/route';
import * as search from '@/app/api/t/[tenantSlug]/crm/search/route';
import * as quickSearch from '@/app/api/t/[tenantSlug]/crm/search/quick/route';
import * as withdrawals from '@/app/api/t/[tenantSlug]/crm/consent/withdrawals/route';
import * as eligibility from '@/app/api/t/[tenantSlug]/crm/consent/eligibility/route';
import * as forms from '@/app/api/t/[tenantSlug]/crm/forms/route';
import * as form from '@/app/api/t/[tenantSlug]/crm/forms/[formId]/route';
import * as versions from '@/app/api/t/[tenantSlug]/crm/forms/[formId]/versions/route';
import * as formStatus from '@/app/api/t/[tenantSlug]/crm/forms/[formId]/status/route';

type CrmKey = 'view' | 'leads_manage' | 'accounts_manage' | 'team_manage' | 'forms_manage';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Handler = (req: NextRequest, args: { params: Promise<any> }) => Promise<Response>;

function ctxWithout(missing: CrmKey | null) {
    const base = getPermissionsForRole('OWNER');
    return {
        requestId: 'req-1',
        userId: 'user-1',
        tenantId: 'tenant-A',
        tenantSlug: 'acme',
        role: 'OWNER',
        permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: true, canExport: true },
        appPermissions: { ...base, crm: { ...base.crm, ...(missing ? { [missing]: false } : {}) } },
        heldModules: ['CRM'],
    };
}

const P = { tenantSlug: 'acme', accountId: 'acc-1', identifierId: 'id-1', personId: 'p-1', leadId: 'lead-1', formId: 'f-1' };

interface Case {
    name: string;
    handler: Handler;
    method: 'GET' | 'POST' | 'PATCH';
    key: CrmKey;
    usecase: string;
    body?: Record<string, unknown>;
    query?: string;
}

const CASES: Case[] = [
    { name: 'accounts GET', handler: accounts.GET, method: 'GET', key: 'view', usecase: 'listCrmAccounts', query: '?status=CUSTOMER&q=acme' },
    { name: 'accounts POST', handler: accounts.POST, method: 'POST', key: 'accounts_manage', usecase: 'createCrmAccount', body: { name: 'Acme' } },
    { name: 'account GET', handler: account.GET, method: 'GET', key: 'view', usecase: 'getCrmAccount' },
    { name: 'account PATCH', handler: account.PATCH, method: 'PATCH', key: 'accounts_manage', usecase: 'updateCrmAccount', body: { version: 1, name: 'Acme' } },
    {
        name: 'identifiers POST',
        handler: identifiers.POST,
        method: 'POST',
        key: 'accounts_manage',
        usecase: 'addCrmIdentifier',
        body: { kind: 'COMPANY_NUMBER', jurisdiction: 'BG', value: '123456789' },
    },
    { name: 'account people POST', handler: accountPeople.POST, method: 'POST', key: 'accounts_manage', usecase: 'linkCrmPersonToAccount', body: { personId: 'p-1' } },
    { name: 'account timeline GET', handler: accountTimeline.GET, method: 'GET', key: 'view', usecase: 'listCrmTimeline' },
    { name: 'account timeline POST', handler: accountTimeline.POST, method: 'POST', key: 'accounts_manage', usecase: 'addCrmNote', body: { text: 'Called' } },
    { name: 'verify POST', handler: verify.POST, method: 'POST', key: 'accounts_manage', usecase: 'verifyCrmIdentifier' },
    { name: 'people GET', handler: people.GET, method: 'GET', key: 'view', usecase: 'listCrmPeople' },
    { name: 'people POST', handler: people.POST, method: 'POST', key: 'accounts_manage', usecase: 'createCrmPerson', body: { fullName: 'Мария' } },
    { name: 'person GET', handler: person.GET, method: 'GET', key: 'view', usecase: 'getCrmPerson' },
    { name: 'person PATCH', handler: person.PATCH, method: 'PATCH', key: 'accounts_manage', usecase: 'updateCrmPerson', body: { version: 1 } },
    { name: 'person timeline GET', handler: personTimeline.GET, method: 'GET', key: 'view', usecase: 'listCrmTimeline' },
    { name: 'person timeline POST', handler: personTimeline.POST, method: 'POST', key: 'accounts_manage', usecase: 'addCrmNote', body: { text: 'Met' } },
    { name: 'leads GET', handler: leads.GET, method: 'GET', key: 'view', usecase: 'listCrmLeads', query: '?queue=unassigned' },
    { name: 'leads POST', handler: leads.POST, method: 'POST', key: 'leads_manage', usecase: 'createCrmLead', body: { personName: 'Иван' } },
    { name: 'lead GET', handler: lead.GET, method: 'GET', key: 'view', usecase: 'getCrmLead' },
    { name: 'assign POST', handler: assign.POST, method: 'POST', key: 'team_manage', usecase: 'assignCrmLead', body: { version: 1, ownerUserId: null } },
    { name: 'qualify POST', handler: qualify.POST, method: 'POST', key: 'leads_manage', usecase: 'qualifyCrmLead', body: { version: 1 } },
    {
        name: 'disqualify POST',
        handler: disqualify.POST,
        method: 'POST',
        key: 'leads_manage',
        usecase: 'disqualifyCrmLead',
        body: { version: 1, reason: 'NOT_A_FIT' },
    },
    { name: 'convert POST', handler: convert.POST, method: 'POST', key: 'accounts_manage', usecase: 'convertCrmLead', body: { version: 1 } },
    { name: 'matches GET', handler: matches.GET, method: 'GET', key: 'view', usecase: 'suggestCrmLeadMatches' },
    { name: 'lead timeline GET', handler: leadTimeline.GET, method: 'GET', key: 'view', usecase: 'listCrmTimeline' },
    { name: 'lead timeline POST', handler: leadTimeline.POST, method: 'POST', key: 'leads_manage', usecase: 'addCrmNote', body: { text: 'Rang' } },
    { name: 'quick search GET', handler: quickSearch.GET, method: 'GET', key: 'view', usecase: 'quickSearchCrm', query: '?q=%D0%9F%D0%B5%D1%82%D1%80%D0%BE%D0%B2' },
    { name: 'search GET', handler: search.GET, method: 'GET', key: 'view', usecase: 'searchCrm', query: '?q=%D0%9F%D0%B5%D1%82%D1%80%D0%BE%D0%B2' },
    {
        name: 'withdrawals POST',
        handler: withdrawals.POST,
        method: 'POST',
        key: 'view',
        usecase: 'recordCrmConsentWithdrawal',
        body: { channel: 'EMAIL', value: 'a@example.test', purposeKey: 'newsletter', code: 'UNSUBSCRIBED' },
    },
    {
        name: 'eligibility POST',
        handler: eligibility.POST,
        method: 'POST',
        key: 'view',
        usecase: 'readCrmConsentEligibility',
        body: { channel: 'EMAIL', value: 'a@example.test', purposeKey: 'newsletter' },
    },
    { name: 'forms GET', handler: forms.GET, method: 'GET', key: 'forms_manage', usecase: 'listCrmIntakeForms' },
    { name: 'forms POST', handler: forms.POST, method: 'POST', key: 'forms_manage', usecase: 'createCrmIntakeForm', body: { title: 'Contact us' } },
    { name: 'form GET', handler: form.GET, method: 'GET', key: 'forms_manage', usecase: 'getCrmIntakeForm' },
    {
        name: 'versions POST',
        handler: versions.POST,
        method: 'POST',
        key: 'forms_manage',
        usecase: 'publishCrmIntakeForm',
        body: { expectedVersion: 1, definition: { fields: [] } },
    },
    {
        name: 'status POST',
        handler: formStatus.POST,
        method: 'POST',
        key: 'forms_manage',
        usecase: 'setCrmIntakeFormStatus',
        body: { expectedVersion: 1, status: 'PAUSED' },
    },
];

function call(c: Case, body: Record<string, unknown> | undefined = c.body, headers: Record<string, string> = {}) {
    const req = new NextRequest(`http://localhost/api/t/acme/crm/x${c.query ?? ''}`, {
        method: c.method,
        ...(body !== undefined ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } } : {}),
    });
    return c.handler(req, { params: Promise.resolve(P) });
}

beforeEach(() => {
    calls.length = 0;
    getTenantCtxMock.mockReset();
});

describe('CRM seller routes', () => {
    it('covers every CRM route handler on disk but the module frame’s own access check', () => {
        // Each module exports exactly the handlers its cases name.
        const exported = [
            accounts, account, identifiers, accountPeople, accountTimeline, verify, people, person, personTimeline,
            leads, lead, assign, qualify, disqualify, convert, matches, leadTimeline, search, quickSearch, withdrawals, eligibility,
            forms, form, versions, formStatus,
        ].flatMap((m) => Object.values(m).filter((v) => typeof v === 'function'));
        expect(new Set(CASES.map((c) => c.handler))).toEqual(new Set(exported));
    });

    it.each(CASES.map((c) => [c.name, c] as const))('%s refuses a caller without its key, before the usecase', async (_n, c) => {
        getTenantCtxMock.mockResolvedValue(ctxWithout(c.key));
        const res = await call(c);
        expect(res.status).toBe(403);
        expect(calls).toEqual([]);
    });

    it.each(CASES.map((c) => [c.name, c] as const))('%s reaches its usecase with the key', async (_n, c) => {
        getTenantCtxMock.mockResolvedValue(ctxWithout(null));
        const res = await call(c);
        expect(res.status).toBeLessThan(300);
        expect(calls.map((x) => x.name)).toEqual([c.usecase]);
        expect(calls[0].args[0]).toMatchObject({ tenantId: 'tenant-A', userId: 'user-1' });
    });

    it.each(CASES.filter((c) => c.body).map((c) => [c.name, c] as const))(
        '%s refuses a body naming a workspace or a creator',
        async (_n, c) => {
            getTenantCtxMock.mockResolvedValue(ctxWithout(null));
            for (const extra of [{ tenantId: 'tenant-B' }, { createdByUserId: 'someone' }, { source: 'FORM' }]) {
                const res = await call(c, { ...c.body, ...extra });
                expect(res.status).toBe(400);
            }
            expect(calls).toEqual([]);
        },
    );

    it('passes the query through to the usecase, parsed', async () => {
        getTenantCtxMock.mockResolvedValue(ctxWithout(null));
        await call(CASES.find((c) => c.name === 'search GET') as Case);
        expect(calls[0].args.slice(1)).toEqual(['Петров', { perType: undefined }]);
        calls.length = 0;
        await call(CASES.find((c) => c.name === 'accounts GET') as Case);
        expect(calls[0].args[1]).toEqual({ status: 'CUSTOMER', q: 'acme' });
    });

    it('takes a list of accounts by id, each once and a page of them at most', async () => {
        getTenantCtxMock.mockResolvedValue(ctxWithout(null));
        const asked = (ids: string) => ({ ...(CASES.find((x) => x.name === 'accounts GET') as Case), query: `?ids=${ids}` });
        expect((await call(asked('a1,b2,a1'))).status).toBe(200);
        expect(calls[0].args[1]).toEqual({ ids: ['a1', 'b2'] });
        calls.length = 0;
        const many = (n: number) => Array.from({ length: n }, (_, i) => `a${i}`).join(',');
        for (const refused of ['', 'a1,', 'a%201', "a1'", many(101)]) expect((await call(asked(refused))).status).toBe(400);
        expect(calls).toEqual([]);
        expect((await call(asked(many(100)))).status).toBe(200);
    });

    it('refuses an unknown status in a list query', async () => {
        getTenantCtxMock.mockResolvedValue(ctxWithout(null));
        const c = { ...(CASES.find((x) => x.name === 'leads GET') as Case), query: '?status=WON' };
        expect((await call(c)).status).toBe(400);
        expect(calls).toEqual([]);
    });

    it('takes a lead’s Idempotency-Key as its submission key; a replay answers 200, a new lead 201', async () => {
        getTenantCtxMock.mockResolvedValue(ctxWithout(null));
        const c = CASES.find((x) => x.name === 'leads POST') as Case;
        const fresh = await call(c, c.body, { 'idempotency-key': 'k-1' });
        expect(fresh.status).toBe(201);
        expect(calls[0].args[1]).toMatchObject({ personName: 'Иван', submissionKey: 'k-1' });
        const replay = await call(c, c.body, { 'idempotency-key': 'seen-before' });
        expect(replay.status).toBe(200);
        // A key in the body wins over the header.
        await call(c, { ...c.body, submissionKey: 'from-body' }, { 'idempotency-key': 'from-header' });
        expect(calls[2].args[1]).toMatchObject({ submissionKey: 'from-body' });
    });
});
