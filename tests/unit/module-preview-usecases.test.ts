/**
 * The first CRM and ERP slices (Inflect Business P01.3): synthetic data
 * behind the module's data gate.
 *
 * The edge, the context builders and the layouts refuse a module path for a
 * workspace that does not hold the module (`module-gate.test.ts`). The
 * usecases ask again, so a caller that reached one some other way (a server
 * component, a future job, a key) still gets nothing: `MODULE_NOT_GRANTED`,
 * a 404. The routes are exercised through their real handlers with the
 * context builder stubbed, which is the second line on its own.
 */
import { NextRequest } from 'next/server';

const mockGetTenantCtx = jest.fn();
jest.mock('@/app-layer/context', () => ({
    getTenantCtx: (...args: unknown[]) => mockGetTenantCtx(...args),
}));
// The grant read: the workspace `acme` belongs to an organization holding every
// module, and has opted out of none, so these cases judge the release flag and
// the workspace. The grant terms themselves are `module-grants-reader.test.ts`'s.
jest.mock('@/lib/prisma', () => ({
    __esModule: true,
    default: {
        tenant: {
            findUnique: jest.fn(async (args: { where: { id: string } }) => ({
                id: args.where.id,
                slug: 'acme',
                organizationId: 'org-1',
                deletedAt: null,
            })),
        },
        organizationModuleGrant: {
            findMany: jest.fn(async (args: { where: { module: { in: string[] } } }) =>
                args.where.module.in.map((module) => ({ module })),
            ),
        },
        tenantModuleOptOut: { findMany: jest.fn(async () => []) },
    },
}));

import { confirmCrmAccess } from '@/app-layer/usecases/crm/access';
import { getCrmPreviewOverview, listCrmPreviewAccounts } from '@/app-layer/usecases/crm/accounts-preview';
import { CRM_PREVIEW_ACCOUNTS } from '@/app-layer/usecases/crm/preview-fixtures';
import { confirmErpAccess } from '@/app-layer/usecases/erp/access';
import { getErpPreviewOverview, listErpPreviewTrialBalance } from '@/app-layer/usecases/erp/accounting-preview';
import { ERP_PREVIEW_TRIAL_BALANCE } from '@/app-layer/usecases/erp/preview-fixtures';
import { MODULE_NOT_GRANTED } from '@/lib/modules/gate';
import { GET as crmAccessGET } from '@/app/api/t/[tenantSlug]/crm/access/route';
import { GET as crmAccountsGET } from '@/app/api/t/[tenantSlug]/crm/accounts/route';
import { GET as erpAccessGET } from '@/app/api/t/[tenantSlug]/erp/access/route';
import { GET as erpAccountingGET } from '@/app/api/t/[tenantSlug]/erp/accounting/route';

import { makeRequestContext } from '../helpers/make-context';

function grant(crm: string | undefined, erp: string | undefined) {
    if (crm === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = crm;
    if (erp === undefined) delete process.env.MODULE_PREVIEW_ERP_TENANTS;
    else process.env.MODULE_PREVIEW_ERP_TENANTS = erp;
}

const ctx = (role: Parameters<typeof makeRequestContext>[0] = 'READER', tenantSlug = 'acme') =>
    makeRequestContext(role, { tenantSlug });

async function reasonOf(fn: () => Promise<unknown>): Promise<string | undefined> {
    try {
        await fn();
        return undefined;
    } catch (err) {
        return (err as { details?: { reason?: string } }).details?.reason ?? (err as Error).message;
    }
}

afterEach(() => grant(undefined, undefined));

describe('the data gate', () => {
    const reads: Array<[string, (c: ReturnType<typeof ctx>) => Promise<unknown>, 'CRM' | 'ERP']> = [
        ['confirmCrmAccess', confirmCrmAccess, 'CRM'],
        ['listCrmPreviewAccounts', listCrmPreviewAccounts, 'CRM'],
        ['getCrmPreviewOverview', getCrmPreviewOverview, 'CRM'],
        ['confirmErpAccess', confirmErpAccess, 'ERP'],
        ['listErpPreviewTrialBalance', listErpPreviewTrialBalance, 'ERP'],
        ['getErpPreviewOverview', getErpPreviewOverview, 'ERP'],
    ];

    it.each(reads)('%s refuses a workspace that holds no module', async (_name, read) => {
        grant(undefined, undefined);
        expect(await reasonOf(() => read(ctx()))).toBe(MODULE_NOT_GRANTED);
    });

    it.each(reads)('%s refuses a workspace that holds only the other module', async (_name, read, module) => {
        grant(module === 'CRM' ? undefined : 'acme', module === 'ERP' ? undefined : 'acme');
        expect(await reasonOf(() => read(ctx()))).toBe(MODULE_NOT_GRANTED);
    });

    it.each(reads)('%s refuses another workspace than the one named', async (_name, read) => {
        grant('beta', 'beta');
        expect(await reasonOf(() => read(ctx('OWNER', 'acme')))).toBe(MODULE_NOT_GRANTED);
    });

    it.each(reads)('%s answers a workspace that holds the module, for every member who can read', async (_name, read) => {
        grant('acme', 'acme');
        for (const role of ['OWNER', 'ADMIN', 'EDITOR', 'READER', 'AUDITOR'] as const) {
            expect(await reasonOf(() => read(ctx(role)))).toBeUndefined();
        }
    });
});

describe('the synthetic CRM accounts', () => {
    it('lists every account, and the overview counts them', async () => {
        grant('acme', undefined);
        const accounts = await listCrmPreviewAccounts(ctx());
        expect(accounts).toHaveLength(CRM_PREVIEW_ACCOUNTS.length);
        expect(new Set(accounts.map((a) => a.id)).size).toBe(accounts.length);
        const overview = await getCrmPreviewOverview(ctx());
        expect(overview.accounts).toBe(accounts.length);
        expect(overview.active).toBe(accounts.filter((a) => a.status === 'ACTIVE').length);
    });
});

describe('the synthetic ERP trial balance', () => {
    it('balances: total debits equal total credits', async () => {
        grant(undefined, 'acme');
        const rows = await listErpPreviewTrialBalance(ctx());
        const debit = rows.reduce((n, r) => n + r.debitCents, 0);
        const credit = rows.reduce((n, r) => n + r.creditCents, 0);
        expect(debit).toBeGreaterThan(0);
        expect(debit).toBe(credit);
        expect(await getErpPreviewOverview(ctx())).toEqual({ accounts: rows.length, debitCents: debit, creditCents: credit, balanced: true });
    });

    it('carries no payroll account (U20: payroll needs its own permission, and arrives with HR)', () => {
        expect(ERP_PREVIEW_TRIAL_BALANCE.some((a) => /^42\d?$/.test(a.code))).toBe(false);
        expect(JSON.stringify(ERP_PREVIEW_TRIAL_BALANCE).toLowerCase()).not.toMatch(/payroll|salar|заплат/);
    });

    it('returns copies, so a caller cannot change the fixture', async () => {
        grant(undefined, 'acme');
        const rows = await listErpPreviewTrialBalance(ctx());
        (rows[0].name as { en: string }).en = 'changed';
        expect(ERP_PREVIEW_TRIAL_BALANCE[0].name.en).not.toBe('changed');
    });
});

describe('the routes refuse through the usecase even when the context lets them through', () => {
    const routes: Array<[string, typeof crmAccessGET, string]> = [
        ['crm/access', crmAccessGET, '/api/t/acme/crm/access'],
        ['crm/accounts', crmAccountsGET, '/api/t/acme/crm/accounts'],
        ['erp/access', erpAccessGET, '/api/t/acme/erp/access'],
        ['erp/accounting', erpAccountingGET, '/api/t/acme/erp/accounting'],
    ];

    beforeEach(() => mockGetTenantCtx.mockReset());

    it.each(routes)('%s: 404 for a workspace without the module', async (_name, GET, url) => {
        grant(undefined, undefined);
        mockGetTenantCtx.mockResolvedValue(ctx('OWNER'));
        const res = await GET(new NextRequest(`http://localhost${url}`), { params: Promise.resolve({ tenantSlug: 'acme' }) });
        expect(res.status).toBe(404);
    });

    it.each(routes)('%s: 200 for a workspace holding it', async (_name, GET, url) => {
        grant('acme', 'acme');
        mockGetTenantCtx.mockResolvedValue(ctx('READER'));
        const res = await GET(new NextRequest(`http://localhost${url}`), { params: Promise.resolve({ tenantSlug: 'acme' }) });
        expect(res.status).toBe(200);
    });
});
