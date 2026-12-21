/**
 * Whether a workspace holds CRM or ERP (Inflect Business P02.1, decisions D2
 * and D14; `src/lib/server/module-grants.server.ts`).
 *
 * Four terms, all required: the release flag names the workspace (U19), its
 * organization holds a live grant (U26), the workspace has not opted out
 * (U26), and the organization's commercial term is not NONE (P12.1b). A
 * workspace with no organization holds nothing. The flag is asked first, so a
 * workspace it does not name (every workspace in production today) costs no
 * read. A lapsed term holds a module READ-ONLY: readable, never acted on.
 */
const mockPrisma = {
    tenant: { findUnique: jest.fn() },
    organizationModuleGrant: { findMany: jest.fn() },
    tenantModuleOptOut: { findMany: jest.fn() },
    organizationModuleSubscription: { findMany: jest.fn() },
    moduleDispatchHold: { findFirst: jest.fn() },
};
jest.mock('@/lib/prisma', () => ({ __esModule: true, default: mockPrisma, prisma: mockPrisma }));

let mockBillingMode: 'SAAS' | 'SELFHOSTED' = 'SELFHOSTED';
jest.mock('@/lib/billing/billing-mode', () => ({ getBillingMode: () => mockBillingMode }));

import type { NextRequest } from 'next/server';
import { MODULE_NOT_GRANTED } from '@/lib/modules/gate';
import {
    MODULE_READ_ONLY,
    assertModuleAdmitsRequest,
    assertTenantHoldsModule,
    readHeldModuleFlags,
    readHeldModules,
    readModuleAccess,
    readModuleJobAdmission,
    tenantHoldsModule,
    tenantMayReadModule,
    tenantSlugMayReadModule,
} from '@/lib/server/module-grants.server';

function setAllowlists(crm: string | undefined, erp: string | undefined) {
    if (crm === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = crm;
    if (erp === undefined) delete process.env.MODULE_PREVIEW_ERP_TENANTS;
    else process.env.MODULE_PREVIEW_ERP_TENANTS = erp;
}

function grants(modules: string[], optOuts: string[] = []) {
    mockPrisma.organizationModuleGrant.findMany.mockImplementation(async (args: { where: { module: { in: string[] } } }) =>
        modules.filter((m) => args.where.module.in.includes(m)).map((module) => ({ module })),
    );
    mockPrisma.tenantModuleOptOut.findMany.mockImplementation(async (args: { where: { module: { in: string[] } } }) =>
        optOuts.filter((m) => args.where.module.in.includes(m)).map((module) => ({ tenantId: 't-acme', module })),
    );
}

const ACME = { id: 't-acme', slug: 'acme', organizationId: 'org-1' };

const DAY = 86_400_000;
const at = (days: number) => new Date(Date.now() + days * DAY);

/** The organization's subscription rows, as the reader selects them. */
function subscriptions(rows: Array<Partial<Record<string, unknown>> & { offer: string; status: string }>) {
    mockPrisma.organizationModuleSubscription.findMany.mockResolvedValue(
        rows.map((r) => ({ seats: null, trialEndsAt: null, graceEndsAt: null, endedAt: null, exportUntil: null, ...r })),
    );
}

beforeEach(() => {
    jest.clearAllMocks();
    mockBillingMode = 'SELFHOSTED';
    grants(['CRM', 'ERP']);
    subscriptions([]);
    mockPrisma.tenant.findUnique.mockResolvedValue({ ...ACME, deletedAt: null });
    mockPrisma.moduleDispatchHold.findFirst.mockResolvedValue(null);
});
afterEach(() => setAllowlists(undefined, undefined));

describe('the four terms', () => {
    it('holds nothing, and reads nothing, while the flag names the workspace for nothing', async () => {
        setAllowlists('beta', 'beta');
        expect(await readHeldModules(ACME)).toEqual([]);
        expect(await tenantHoldsModule(ACME, 'CRM')).toBe(false);
        expect(mockPrisma.organizationModuleGrant.findMany).not.toHaveBeenCalled();
        expect(mockPrisma.tenantModuleOptOut.findMany).not.toHaveBeenCalled();
    });

    it('holds a module the flag names AND the organization was granted', async () => {
        setAllowlists('acme', 'acme');
        grants(['CRM']);
        expect(await readHeldModules(ACME)).toEqual(['CRM']);
        expect(await readHeldModuleFlags(ACME)).toEqual({ crm: true, erp: false, pm: false });
        expect(mockPrisma.organizationModuleGrant.findMany.mock.calls[0][0]).toMatchObject({
            where: { organizationId: 'org-1', revokedAt: null },
        });
    });

    it('holds nothing the flag does not name, whatever the organization was granted', async () => {
        setAllowlists('acme', undefined);
        expect(await readHeldModules(ACME)).toEqual(['CRM']);
        expect(await tenantHoldsModule(ACME, 'ERP')).toBe(false);
    });

    it('holds nothing its organization was not granted (a withdrawn grant reads as none)', async () => {
        setAllowlists('acme', 'acme');
        grants([]);
        expect(await readHeldModules(ACME)).toEqual([]);
        expect(mockPrisma.tenantModuleOptOut.findMany).not.toHaveBeenCalled();
    });

    it('holds nothing it opted out of', async () => {
        setAllowlists('acme', 'acme');
        grants(['CRM', 'ERP'], ['ERP']);
        expect(await readHeldModules(ACME)).toEqual(['CRM']);
        expect(mockPrisma.tenantModuleOptOut.findMany.mock.calls[0][0]).toMatchObject({
            where: { tenantId: { in: ['t-acme'] } },
        });
    });

    it('holds nothing without an organization, and reads nothing', async () => {
        setAllowlists('acme', 'acme');
        expect(await readHeldModules({ ...ACME, organizationId: null })).toEqual([]);
        expect(mockPrisma.organizationModuleGrant.findMany).not.toHaveBeenCalled();
    });

    it('bounds every read', async () => {
        setAllowlists('acme', 'acme');
        await readHeldModules(ACME);
        expect(mockPrisma.organizationModuleGrant.findMany.mock.calls[0][0].take).toBeGreaterThan(0);
        expect(mockPrisma.tenantModuleOptOut.findMany.mock.calls[0][0].take).toBeGreaterThan(0);
    });
});

describe('the commercial term (P12.1b)', () => {
    beforeEach(() => setAllowlists('acme', 'acme'));

    it('self-hosted with no subscription holds in full, after one bounded read of the subscriptions', async () => {
        expect(await readModuleAccess(ACME)).toEqual({ full: ['CRM', 'ERP'], readOnly: [] });
        expect(mockPrisma.organizationModuleSubscription.findMany).toHaveBeenCalledTimes(1);
        expect(mockPrisma.organizationModuleSubscription.findMany.mock.calls[0][0]).toMatchObject({
            where: { organizationId: 'org-1' },
        });
        expect(mockPrisma.organizationModuleSubscription.findMany.mock.calls[0][0].take).toBeGreaterThan(0);
    });

    it('a hosted deployment with no subscription holds nothing, and reads no opt-out', async () => {
        mockBillingMode = 'SAAS';
        expect(await readModuleAccess(ACME)).toEqual({ full: [], readOnly: [] });
        expect(mockPrisma.tenantModuleOptOut.findMany).not.toHaveBeenCalled();
    });

    it('a lapsed trial holds the module read-only: readable, never acted on', async () => {
        subscriptions([{ offer: 'CRM', status: 'TRIALING', trialEndsAt: at(-20), graceEndsAt: at(-6) }]);
        expect(await readModuleAccess(ACME)).toEqual({ full: ['ERP'], readOnly: ['CRM'] });
        expect(await readHeldModules(ACME)).toEqual(['ERP']);
        expect(await tenantHoldsModule(ACME, 'CRM')).toBe(false);
        expect(await tenantMayReadModule(ACME, 'CRM')).toBe(true);
        expect(await readHeldModuleFlags(ACME)).toEqual({ crm: true, erp: true, pm: false });
    });

    it('a suspension holds read-only and an ended subscription holds nothing', async () => {
        subscriptions([
            { offer: 'CRM', status: 'SUSPENDED' },
            { offer: 'ERP', status: 'ENDED', endedAt: at(-1), exportUntil: at(29) },
        ]);
        expect(await readModuleAccess(ACME)).toEqual({ full: [], readOnly: ['CRM'] });
        expect(await tenantMayReadModule(ACME, 'ERP')).toBe(false);
    });

    it('the best covering offer wins: a live BUSINESS subscription keeps a suspended CRM in full', async () => {
        subscriptions([
            { offer: 'CRM', status: 'SUSPENDED' },
            { offer: 'BUSINESS', status: 'ACTIVE' },
        ]);
        expect(await readModuleAccess(ACME)).toEqual({ full: ['CRM', 'ERP'], readOnly: [] });
    });

    it('never grants: a live subscription without the organization’s grant holds nothing, and is not read', async () => {
        grants([]);
        subscriptions([{ offer: 'BUSINESS', status: 'ACTIVE' }]);
        expect(await readModuleAccess(ACME)).toEqual({ full: [], readOnly: [] });
        expect(mockPrisma.organizationModuleSubscription.findMany).not.toHaveBeenCalled();
    });

    it('never restores an opt-out: a read-only module the workspace switched off stays off', async () => {
        grants(['CRM', 'ERP'], ['CRM']);
        subscriptions([{ offer: 'CRM', status: 'SUSPENDED' }]);
        expect(await readModuleAccess(ACME)).toEqual({ full: ['ERP'], readOnly: [] });
    });

    it('a job of a read-only module is refused as MODULE_READ_ONLY, of another module as before', async () => {
        mockPrisma.tenant.findUnique.mockResolvedValue({ ...ACME, deletedAt: null });
        subscriptions([{ offer: 'CRM', status: 'SUSPENDED' }]);
        expect(await readModuleJobAdmission('CRM', { tenantId: 't-acme' })).toEqual({
            admitted: false,
            reason: MODULE_READ_ONLY,
        });
        expect(await readModuleJobAdmission('ERP', { tenantId: 't-acme' })).toEqual({
            admitted: true,
            heldModules: ['ERP'],
        });
    });
});

describe('a dispatch hold after a restore (P13.2a)', () => {
    beforeEach(() => setAllowlists('acme', 'acme'));

    it('refuses a held module\'s job as DISPATCH_HELD, asking only that workspace and module, and admits another', async () => {
        mockPrisma.moduleDispatchHold.findFirst.mockImplementation(async (args: { where: { module: string } }) =>
            args.where.module === 'CRM' ? { id: 'h1' } : null,
        );
        expect(await readModuleJobAdmission('CRM', { tenantId: 't-acme' })).toEqual({ admitted: false, reason: 'DISPATCH_HELD' });
        expect(mockPrisma.moduleDispatchHold.findFirst.mock.calls[0][0]).toMatchObject({
            where: { tenantId: 't-acme', module: 'CRM', releasedAt: null },
        });
        expect(await readModuleJobAdmission('ERP', { tenantId: 't-acme' })).toEqual({ admitted: true, heldModules: ['CRM', 'ERP'] });
    });

    it('does not read the hold for a module the workspace does not hold in full', async () => {
        grants(['ERP']);
        expect(await readModuleJobAdmission('CRM', { tenantId: 't-acme' })).toEqual({ admitted: false, reason: 'MODULE_NOT_HELD' });
        expect(mockPrisma.moduleDispatchHold.findFirst).not.toHaveBeenCalled();
    });
});

describe('the API gate and a read-only module', () => {
    const req = (method: string, path: string) =>
        ({ method, url: `https://app.example${path}` }) as unknown as NextRequest;

    beforeEach(() => {
        setAllowlists('acme', 'acme');
        subscriptions([{ offer: 'CRM', status: 'SUSPENDED' }]);
    });

    it.each(['GET', 'HEAD'])('admits a %s under the module root', async (method) => {
        await expect(assertModuleAdmitsRequest(ACME, req(method, '/api/t/acme/crm/accounts'))).resolves.toBeUndefined();
    });

    it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('refuses a %s as a 403 MODULE_READ_ONLY', async (method) => {
        await expect(assertModuleAdmitsRequest(ACME, req(method, '/api/t/acme/crm/accounts'))).rejects.toMatchObject({
            status: 403,
            details: { reason: MODULE_READ_ONLY },
        });
    });

    it('refuses a write to the module’s admin section the same way', async () => {
        await expect(
            assertModuleAdmitsRequest(ACME, req('POST', '/api/t/acme/admin/crm/pipelines')),
        ).rejects.toMatchObject({ status: 403, details: { reason: MODULE_READ_ONLY } });
    });

    it('leaves a module held in full untouched', async () => {
        await expect(assertModuleAdmitsRequest(ACME, req('POST', '/api/t/acme/erp/journals'))).resolves.toBeUndefined();
    });

    it('a module the workspace does not hold at all is still a 404', async () => {
        subscriptions([{ offer: 'CRM', status: 'ENDED', endedAt: at(-40) }]);
        await expect(assertModuleAdmitsRequest(ACME, req('GET', '/api/t/acme/crm/accounts'))).rejects.toMatchObject({
            status: 404,
            details: { reason: MODULE_NOT_GRANTED },
        });
    });
});

describe('the page gate, by slug', () => {
    it('reads the live workspace the slug names', async () => {
        setAllowlists('acme', undefined);
        expect(await tenantSlugMayReadModule('acme', 'CRM')).toBe(true);
        expect(mockPrisma.tenant.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { slug: 'acme' } }));
    });

    it('a soft-deleted or unknown workspace holds nothing', async () => {
        setAllowlists('acme', undefined);
        mockPrisma.tenant.findUnique.mockResolvedValueOnce({ ...ACME, deletedAt: new Date() });
        expect(await tenantSlugMayReadModule('acme', 'CRM')).toBe(false);
        mockPrisma.tenant.findUnique.mockResolvedValueOnce(null);
        expect(await tenantSlugMayReadModule('acme', 'CRM')).toBe(false);
    });

    it('reads nothing for a slug the flag does not name', async () => {
        expect(await tenantSlugMayReadModule('acme', 'CRM')).toBe(false);
        expect(mockPrisma.tenant.findUnique).not.toHaveBeenCalled();
    });
});

describe('the data gate', () => {
    const ctx = (tenantSlug: string | undefined, tenantId: string | null = 't-acme') => ({ tenantId, tenantSlug });

    it('answers a context whose workspace holds the module', async () => {
        setAllowlists('acme', undefined);
        await expect(assertTenantHoldsModule(ctx('acme'), 'CRM')).resolves.toBeUndefined();
        expect(mockPrisma.tenant.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 't-acme' } }));
    });

    it.each([
        ['no slug', ctx(undefined)],
        ['no workspace', ctx('acme', null)],
    ])('refuses a context with %s, reading nothing', async (_label, c) => {
        setAllowlists('acme', 'acme');
        await expect(assertTenantHoldsModule(c, 'CRM')).rejects.toMatchObject({
            status: 404,
            details: { reason: MODULE_NOT_GRANTED },
        });
        expect(mockPrisma.tenant.findUnique).not.toHaveBeenCalled();
    });

    it('answers a read-only module: its data may be read, and its keys refuse every write', async () => {
        setAllowlists('acme', undefined);
        subscriptions([{ offer: 'CRM', status: 'SUSPENDED' }]);
        await expect(assertTenantHoldsModule(ctx('acme'), 'CRM')).resolves.toBeUndefined();
    });

    it('refuses when the organization holds no grant or the workspace opted out', async () => {
        setAllowlists('acme', 'acme');
        grants([]);
        await expect(assertTenantHoldsModule(ctx('acme'), 'CRM')).rejects.toMatchObject({ status: 404 });
        grants(['CRM'], ['CRM']);
        await expect(assertTenantHoldsModule(ctx('acme'), 'CRM')).rejects.toMatchObject({ status: 404 });
    });

    it('judges the workspace row, not the context’s slug: a slug naming another workspace is refused', async () => {
        // The context says `acme`, which the flag names; the row it points at is `beta`.
        setAllowlists('acme', undefined);
        mockPrisma.tenant.findUnique.mockResolvedValueOnce({ id: 't-acme', slug: 'beta', organizationId: 'org-1', deletedAt: null });
        await expect(assertTenantHoldsModule(ctx('acme'), 'CRM')).rejects.toMatchObject({ status: 404 });
    });
});
