/**
 * Which granted modules an organization holds, and which of its workspaces a
 * person opens one in (Inflect Business P01.4, P02.1;
 * `src/lib/server/org-modules.server.ts`).
 *
 * An organization holds a module when one of its live workspaces does: the
 * organization holds a live grant (U26), the release flag names the workspace
 * (U19), and the workspace has not opted out. Nothing is read while the
 * deployment names no workspace, and an organization reader is listed only the
 * workspaces they are a member of (#5309 item 16's rule).
 */
const mockPrisma = {
    tenant: { findMany: jest.fn() },
    tenantMembership: { findMany: jest.fn() },
    organizationModuleGrant: { findMany: jest.fn() },
    // No subscription: a self-hosted deployment holds a granted module in full (P12.1a's term).
    organizationModuleSubscription: { findMany: jest.fn(async () => []) },
    tenantModuleOptOut: { findMany: jest.fn() },
};
jest.mock('@/lib/prisma', () => ({ __esModule: true, default: mockPrisma, prisma: mockPrisma }));

import {
    orgGrantedModules,
    orgHoldsModule,
    moduleFlagsAdmittedByEdition,
    orgModuleFlags,
    orgModuleWorkspaces,
} from '@/lib/server/org-modules.server';

function setAllowlists(crm: string | undefined, erp: string | undefined) {
    if (crm === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = crm;
    if (erp === undefined) delete process.env.MODULE_PREVIEW_ERP_TENANTS;
    else process.env.MODULE_PREVIEW_ERP_TENANTS = erp;
}

const WORKSPACES = [
    { id: 't-acme', slug: 'acme', name: 'Acme' },
    { id: 't-beta', slug: 'beta', name: 'Beta' },
    { id: 't-gamma', slug: 'gamma', name: 'Gamma' },
];

/** The organization's live grants, and the workspaces' opt-outs, as the reads answer them. */
function grants(modules: string[], optOuts: Array<{ tenantId: string; module: string }> = []) {
    mockPrisma.organizationModuleGrant.findMany.mockImplementation(async (args: { where: { module: { in: string[] } } }) =>
        modules.filter((m) => args.where.module.in.includes(m)).map((module) => ({ module })),
    );
    mockPrisma.tenantModuleOptOut.findMany.mockImplementation(
        async (args: { where: { tenantId: { in: string[] }; module: { in: string[] } } }) =>
            optOuts.filter((o) => args.where.tenantId.in.includes(o.tenantId) && args.where.module.in.includes(o.module)),
    );
}

beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.tenant.findMany.mockResolvedValue(WORKSPACES);
    mockPrisma.tenantMembership.findMany.mockResolvedValue([]);
    grants(['CRM', 'ERP']);
});
afterEach(() => setAllowlists(undefined, undefined));

describe('what an organization holds', () => {
    it('holds nothing, and reads nothing, while the deployment names no workspace', async () => {
        expect(await orgGrantedModules('org-1')).toEqual([]);
        expect(await orgModuleFlags('org-1')).toEqual({ crm: false, erp: false, pm: false });
        expect(mockPrisma.tenant.findMany).not.toHaveBeenCalled();
        expect(mockPrisma.organizationModuleGrant.findMany).not.toHaveBeenCalled();
    });

    it('holds a module when one of its live workspaces does, and only then', async () => {
        setAllowlists('beta', 'elsewhere');
        expect(await orgGrantedModules('org-1')).toEqual(['CRM']);
        expect(await orgHoldsModule('org-1', 'ERP')).toBe(false);
        const where = mockPrisma.tenant.findMany.mock.calls[0][0];
        expect(where).toMatchObject({ where: { organizationId: 'org-1', deletedAt: null } });
        expect(where.take).toBeGreaterThan(0);
    });

    it('holds nothing it was not granted, whatever the flag names', async () => {
        setAllowlists('acme,beta', 'acme,beta');
        grants(['ERP']);
        expect(await orgGrantedModules('org-1')).toEqual(['ERP']);
        grants([]);
        expect(await orgModuleFlags('org-1')).toEqual({ crm: false, erp: false, pm: false });
        // Only live grants are asked for.
        expect(mockPrisma.organizationModuleGrant.findMany.mock.calls[0][0]).toMatchObject({
            where: { organizationId: 'org-1', revokedAt: null },
        });
    });

    it('holds nothing when every workspace the flag names has opted out', async () => {
        setAllowlists('acme,beta', undefined);
        grants(['CRM'], [
            { tenantId: 't-acme', module: 'CRM' },
            { tenantId: 't-beta', module: 'CRM' },
        ]);
        expect(await orgHoldsModule('org-1', 'CRM')).toBe(false);
    });
});

describe('the flags the organization switcher reads', () => {
    it('carries every held module the edition admits, PM like CRM and ERP', () => {
        expect(moduleFlagsAdmittedByEdition({ crm: true, erp: false, pm: true }, 'COMPLIANCE', 'acme')).toEqual({ crm: true, erp: false, pm: true });
        expect(moduleFlagsAdmittedByEdition({ crm: true, erp: true, pm: true }, 'AUDIT', 'acme')).toEqual({ crm: false, erp: false, pm: false });
    });
});

describe('the workspaces a person opens a module in', () => {
    beforeEach(() => setAllowlists('acme,beta', undefined));

    it.each(['ORG_ADMIN', 'ORG_OWNER'])('an %s is listed every workspace holding it, with no membership read', async (orgRole) => {
        const listed = await orgModuleWorkspaces({ organizationId: 'org-1', userId: 'u-1', orgRole }, 'CRM');
        expect(listed).toEqual([
            { slug: 'acme', name: 'Acme' },
            { slug: 'beta', name: 'Beta' },
        ]);
        expect(mockPrisma.tenantMembership.findMany).not.toHaveBeenCalled();
    });

    it('leaves out a workspace that opted out', async () => {
        grants(['CRM'], [{ tenantId: 't-acme', module: 'CRM' }]);
        const listed = await orgModuleWorkspaces({ organizationId: 'org-1', userId: 'u-1', orgRole: 'ORG_ADMIN' }, 'CRM');
        expect(listed).toEqual([{ slug: 'beta', name: 'Beta' }]);
    });

    it('an ORG_READER is listed only those they hold an ACTIVE membership in', async () => {
        mockPrisma.tenantMembership.findMany.mockResolvedValue([{ tenantId: 't-beta' }]);
        const listed = await orgModuleWorkspaces({ organizationId: 'org-1', userId: 'u-1', orgRole: 'ORG_READER' }, 'CRM');
        expect(listed).toEqual([{ slug: 'beta', name: 'Beta' }]);
        expect(mockPrisma.tenantMembership.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { userId: 'u-1', status: 'ACTIVE', tenantId: { in: ['t-acme', 't-beta'] } },
                take: 2,
            }),
        );
    });

    it('lists nothing for a module no workspace holds', async () => {
        expect(await orgModuleWorkspaces({ organizationId: 'org-1', userId: 'u-1', orgRole: 'ORG_ADMIN' }, 'ERP')).toEqual([]);
        expect(mockPrisma.tenant.findMany).not.toHaveBeenCalled();
    });
});
