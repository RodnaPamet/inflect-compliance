/**
 * Whether a workspace holds CRM or ERP (Inflect Business P02.1, decisions D2
 * and D14; `src/lib/server/module-grants.server.ts`).
 *
 * Three terms, all required: the release flag names the workspace (U19), its
 * organization holds a live grant (U26), and the workspace has not opted out
 * (U26). A workspace with no organization holds nothing. The flag is asked
 * first, so a workspace it does not name (every workspace in production
 * today) costs no read.
 */
const mockPrisma = {
    tenant: { findUnique: jest.fn() },
    organizationModuleGrant: { findMany: jest.fn() },
    tenantModuleOptOut: { findMany: jest.fn() },
};
jest.mock('@/lib/prisma', () => ({ __esModule: true, default: mockPrisma, prisma: mockPrisma }));

import { MODULE_NOT_GRANTED } from '@/lib/modules/gate';
import {
    assertTenantHoldsModule,
    readHeldModuleFlags,
    readHeldModules,
    tenantHoldsModule,
    tenantSlugHoldsModule,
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

beforeEach(() => {
    jest.clearAllMocks();
    grants(['CRM', 'ERP']);
    mockPrisma.tenant.findUnique.mockResolvedValue({ ...ACME, deletedAt: null });
});
afterEach(() => setAllowlists(undefined, undefined));

describe('the three terms', () => {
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

describe('the page gate, by slug', () => {
    it('reads the live workspace the slug names', async () => {
        setAllowlists('acme', undefined);
        expect(await tenantSlugHoldsModule('acme', 'CRM')).toBe(true);
        expect(mockPrisma.tenant.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { slug: 'acme' } }));
    });

    it('a soft-deleted or unknown workspace holds nothing', async () => {
        setAllowlists('acme', undefined);
        mockPrisma.tenant.findUnique.mockResolvedValueOnce({ ...ACME, deletedAt: new Date() });
        expect(await tenantSlugHoldsModule('acme', 'CRM')).toBe(false);
        mockPrisma.tenant.findUnique.mockResolvedValueOnce(null);
        expect(await tenantSlugHoldsModule('acme', 'CRM')).toBe(false);
    });

    it('reads nothing for a slug the flag does not name', async () => {
        expect(await tenantSlugHoldsModule('acme', 'CRM')).toBe(false);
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
