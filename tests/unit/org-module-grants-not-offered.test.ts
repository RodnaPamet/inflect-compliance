/**
 * PM, Islestone's module (owner decisions 798 and 807), ships readers first:
 * deploy 1 (pull request P2) teaches every reader the `GrantedModule` value and
 * no writer takes it. The grant and the workspace opt-out refuse it by name,
 * before any read or write, until deploy 2 removes it from
 * `MODULES_NOT_OFFERED_YET`. CRM and ERP are unchanged.
 */
const mockPrisma = {
    organization: { findUnique: jest.fn() },
    organizationModuleGrant: { updateMany: jest.fn(), create: jest.fn() },
    tenant: { findFirst: jest.fn(), count: jest.fn() },
    tenantModuleOptOut: { create: jest.fn(), deleteMany: jest.fn() },
};
jest.mock('@/lib/prisma', () => ({ __esModule: true, default: mockPrisma, prisma: mockPrisma }));
jest.mock('@/lib/edition/tenant-edition', () => ({ readTenantEdition: jest.fn(async () => 'COMPLIANCE') }));
jest.mock('@/lib/audit/org-audit-writer', () => ({ appendOrgAuditEntry: jest.fn(async () => undefined) }));

import { ConflictError } from '@/lib/errors/types';
import {
    MODULE_NOT_OFFERED_YET,
    MODULES_NOT_OFFERED_YET,
    setOrganizationModuleGrantAsPlatform,
    setWorkspaceModuleOptOut,
} from '@/app-layer/usecases/org-module-grants';
import type { OrgContext } from '@/app-layer/types';

const orgCtx = { organizationId: 'org-1', permissions: { canManageModules: true, canViewPortfolio: true } } as unknown as OrgContext;

async function refusal(p: Promise<unknown>): Promise<unknown> {
    try {
        await p;
    } catch (err) {
        if (err instanceof ConflictError) return (err as ConflictError & { details?: { reason?: string } }).details?.reason ?? err.message;
        throw err;
    }
    return 'no refusal';
}

beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.organization.findUnique.mockResolvedValue({ id: 'org-1', slug: 'acme-org' });
    mockPrisma.tenant.findFirst.mockResolvedValue({ id: 't-1', slug: 'acme' });
});

describe('PM is not offered yet (deploy 1 of 2)', () => {
    it('is the one module held back', () => {
        expect(MODULES_NOT_OFFERED_YET).toEqual(['PM']);
    });

    it.each([true, false])('a grant naming PM (granted: %s) is refused, and nothing is written', async (granted) => {
        expect(await refusal(setOrganizationModuleGrantAsPlatform({ organizationSlug: 'acme-org', module: 'PM', granted }))).toBe(
            MODULE_NOT_OFFERED_YET,
        );
        expect(mockPrisma.organizationModuleGrant.updateMany).not.toHaveBeenCalled();
        expect(mockPrisma.organizationModuleGrant.create).not.toHaveBeenCalled();
    });

    it.each([true, false])('a workspace switch naming PM (optedOut: %s) is refused before the workspace is read', async (optedOut) => {
        expect(await refusal(setWorkspaceModuleOptOut(orgCtx, { tenantSlug: 'acme', module: 'PM', optedOut }))).toBe(MODULE_NOT_OFFERED_YET);
        expect(mockPrisma.tenant.findFirst).not.toHaveBeenCalled();
        expect(mockPrisma.tenantModuleOptOut.create).not.toHaveBeenCalled();
        expect(mockPrisma.tenantModuleOptOut.deleteMany).not.toHaveBeenCalled();
    });

    it('a CRM switch is not refused by it', async () => {
        mockPrisma.tenantModuleOptOut.create.mockResolvedValue({});
        expect(await refusal(setWorkspaceModuleOptOut(orgCtx, { tenantSlug: 'acme', module: 'CRM', optedOut: true }))).toBe('no refusal');
        expect(mockPrisma.tenantModuleOptOut.create).toHaveBeenCalledTimes(1);
    });
});
