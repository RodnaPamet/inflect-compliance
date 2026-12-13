/**
 * Which granted modules an organization holds, and which of its workspaces a
 * person opens one in (Inflect Business P01.4,
 * `src/lib/server/org-modules.server.ts`).
 *
 * Until P02's organization grants, an organization holds a module when one of
 * its live workspaces does, by the per-workspace grant source. Nothing is read
 * while the deployment names no workspace, and an organization reader is
 * listed only the workspaces they are a member of (#5309 item 16's rule).
 */
const mockPrisma = {
    tenant: { findMany: jest.fn() },
    tenantMembership: { findMany: jest.fn() },
};
jest.mock('@/lib/prisma', () => ({ __esModule: true, default: mockPrisma, prisma: mockPrisma }));

import {
    orgGrantedModules,
    orgHoldsModule,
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

beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.tenant.findMany.mockResolvedValue(WORKSPACES);
    mockPrisma.tenantMembership.findMany.mockResolvedValue([]);
});
afterEach(() => setAllowlists(undefined, undefined));

describe('what an organization holds', () => {
    it('holds nothing, and reads nothing, while the deployment names no workspace', async () => {
        expect(await orgGrantedModules('org-1')).toEqual([]);
        expect(await orgModuleFlags('org-1')).toEqual({ crm: false, erp: false });
        expect(mockPrisma.tenant.findMany).not.toHaveBeenCalled();
    });

    it('holds a module when one of its live workspaces does, and only then', async () => {
        setAllowlists('beta', 'elsewhere');
        expect(await orgGrantedModules('org-1')).toEqual(['CRM']);
        expect(await orgHoldsModule('org-1', 'ERP')).toBe(false);
        const where = mockPrisma.tenant.findMany.mock.calls[0][0];
        expect(where).toMatchObject({ where: { organizationId: 'org-1', deletedAt: null } });
        expect(where.take).toBeGreaterThan(0);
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
