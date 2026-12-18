/**
 * PM, Islestone's module (owner decisions 798 and 807), shipped readers first
 * (pull request P2). Deploy 2 (P3) lets the grant and the workspace opt-out take
 * it, and decision 836 holds it apart from CRM and ERP until U16 is decided for
 * them. The database behaviour is `tests/integration/org-module-grants.test.ts`.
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
import { GRANTED_MODULES } from '@/lib/modules/gate';
import {
    MODULES_NOT_COMBINED,
    MODULES_NOT_OFFERED_YET,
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

describe('PM is offered (deploy 2 of 2)', () => {
    it('no granted module is held back', () => {
        expect(MODULES_NOT_OFFERED_YET).toEqual([]);
    });

    it.each(GRANTED_MODULES)('a workspace switch naming %s is written', async (module) => {
        mockPrisma.tenantModuleOptOut.create.mockResolvedValue({});
        expect(await refusal(setWorkspaceModuleOptOut(orgCtx, { tenantSlug: 'acme', module, optedOut: true }))).toBe('no refusal');
        expect(mockPrisma.tenantModuleOptOut.create).toHaveBeenCalledWith({ data: { tenantId: 't-1', module } });
    });
});

describe('the modules not combined yet (decision 836)', () => {
    it('holds PM apart from CRM and ERP, and nothing else', () => {
        expect(MODULES_NOT_COMBINED).toEqual({ PM: ['CRM', 'ERP'], CRM: ['PM'], ERP: ['PM'] });
    });

    it('is symmetric: a module refused beside another refuses it back', () => {
        for (const [module, others] of Object.entries(MODULES_NOT_COMBINED)) {
            for (const other of others ?? []) {
                expect(MODULES_NOT_COMBINED[other]).toContain(module);
            }
        }
    });
});
