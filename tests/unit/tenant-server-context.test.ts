/**
 * Unit tests for the server-side tenant context resolver.
 *
 * Tests resolveTenantBySlug and getTenantServerContext from
 * @/lib/server/tenant-context.server.
 *
 * Uses mocked Prisma client (same pattern as tenant-context.test.ts).
 */

// ─── Mocks ───

import { gateFactsRow } from '../helpers/gate-facts';

const mockPrisma = {
    tenant: {
        findUnique: jest.fn(),
    },
    tenantMembership: {
        findUnique: jest.fn(),
    },
    // `getTenantServerContext` reads the tenant's optional modules (#2964).
    // Defaults to an ABSENT row, which is the production default — a tenant
    // nobody has configured has no optional modules — so every existing
    // assertion below exercises the same shape it did before.
    tenantSecuritySettings: {
        findUnique: jest.fn(async () => null),
    },
    // What the workspace and the person hold, asked in one statement: no provider
    // enforces single sign-on here, and no module is held.
    $queryRaw: async () => [gateFactsRow()],
};

jest.mock('@/lib/prisma', () => ({
    __esModule: true,
    default: mockPrisma,
}));

// The held modules' own reads are `module-grants`' tests; here, what the context carries of the answer.
const mockHeldFlags = jest.fn(async (): Promise<Record<string, boolean>> => ({ crm: false, erp: false, pm: false }));
const mockAccess = jest.fn((...args: unknown[]) => jest.requireActual('@/lib/server/module-grants.server').readModuleAccess(...args));
jest.mock('@/lib/server/module-grants.server', () => ({
    ...jest.requireActual('@/lib/server/module-grants.server'),
    readHeldModuleFlags: () => mockHeldFlags(),
    readModuleAccess: (...args: unknown[]) => mockAccess(...args),
}));

import {
    resolveTenantBySlug,
    getTenantServerContext,
} from '@/lib/server/tenant-context.server';

import { GRANTED_MODULE_ROOTS, heldGrantedModules } from '@/lib/modules/gate';

// ─── Test fixtures ───

const TENANT = {
    id: 'tenant-1',
    slug: 'acme-corp',
    name: 'Acme Corp',
    industry: 'Tech',
    scope: null,
    context: null,
    interestedParties: null,
    boundaries: null,
    exclusions: null,
    reminderDaysBefore: 14,
    maxRiskScale: 5,
    createdAt: new Date(),
    updatedAt: new Date(),
};

const MEMBERSHIP_ADMIN = {
    id: 'member-1',
    tenantId: 'tenant-1',
    userId: 'user-1',
    role: 'ADMIN' as const,
    status: 'ACTIVE',
    createdAt: new Date(),
    updatedAt: new Date(),
};

const MEMBERSHIP_EDITOR = {
    ...MEMBERSHIP_ADMIN,
    id: 'member-2',
    role: 'EDITOR' as const,
};

const MEMBERSHIP_DEACTIVATED = {
    ...MEMBERSHIP_ADMIN,
    id: 'member-3',
    status: 'DEACTIVATED',
};

// ─── resolveTenantBySlug ───

describe('resolveTenantBySlug', () => {
    beforeEach(() => jest.clearAllMocks());

    it('returns tenant record for valid slug', async () => {
        mockPrisma.tenant.findUnique.mockResolvedValue({
            id: 'tenant-1',
            slug: 'acme-corp',
            name: 'Acme Corp',
        });

        const result = await resolveTenantBySlug('acme-corp');

        expect(result).toEqual({
            id: 'tenant-1',
            slug: 'acme-corp',
            name: 'Acme Corp',
        });
        expect(mockPrisma.tenant.findUnique).toHaveBeenCalledWith({
            where: { slug: 'acme-corp' },
            select: { id: true, slug: true, name: true, currencySymbol: true },
        });
    });

    it('throws NOT_FOUND for unknown slug', async () => {
        mockPrisma.tenant.findUnique.mockResolvedValue(null);

        await expect(
            resolveTenantBySlug('does-not-exist')
        ).rejects.toThrow('Tenant not found');
    });

    it('only selects id, slug, name, currencySymbol (no overfetch)', async () => {
        mockPrisma.tenant.findUnique.mockResolvedValue({
            id: 'tenant-1',
            slug: 'acme-corp',
            name: 'Acme Corp',
        });

        await resolveTenantBySlug('acme-corp');

        const call = mockPrisma.tenant.findUnique.mock.calls[0][0];
        expect(call.select).toEqual({ id: true, slug: true, name: true, currencySymbol: true });
    });
});

// ─── getTenantServerContext ───

describe('getTenantServerContext', () => {
    beforeEach(() => jest.clearAllMocks());

    it('returns full context for valid slug and membership', async () => {
        mockPrisma.tenant.findUnique.mockResolvedValue(TENANT);
        mockPrisma.tenantMembership.findUnique.mockResolvedValue(MEMBERSHIP_ADMIN);

        const ctx = await getTenantServerContext({
            tenantSlug: 'acme-corp',
            userId: 'user-1',
            ssoTenantId: null, signInMethod: null, entraGateDeniedTenantIds: null, mfa: {}, pathname: null,
        });

        expect(ctx.tenant).toEqual({
            id: 'tenant-1',
            slug: 'acme-corp',
            name: 'Acme Corp',
            // RQ3-OB-A — mock tenants without the column fall back to €.
            currencySymbol: '€',
        });
        expect(ctx.role).toBe('ADMIN');
        expect(ctx.permissions.canRead).toBe(true);
        expect(ctx.permissions.canWrite).toBe(true);
        expect(ctx.permissions.canAdmin).toBe(true);
    });

    it('carries every held module of the registry to the shell, PM like CRM and ERP', async () => {
        mockPrisma.tenant.findUnique.mockResolvedValue(TENANT);
        mockPrisma.tenantMembership.findUnique.mockResolvedValue(MEMBERSHIP_ADMIN);
        const roots = Object.keys(GRANTED_MODULE_ROOTS);
        mockHeldFlags.mockResolvedValueOnce(Object.fromEntries(roots.map((r) => [r, true])));
        const ctx = await getTenantServerContext({
            tenantSlug: 'acme-corp',
            userId: 'user-1',
            ssoTenantId: null, signInMethod: null, entraGateDeniedTenantIds: null, mfa: {}, pathname: null,
        });
        expect(heldGrantedModules(ctx.modules)).toEqual(Object.values(GRANTED_MODULE_ROOTS));
        expect(ctx.modules.processCanvas).toBe(false);
    });

    it('names the modules the workspace may only read, so that their pages can say so', async () => {
        mockPrisma.tenant.findUnique.mockResolvedValue(TENANT);
        mockPrisma.tenantMembership.findUnique.mockResolvedValue({ ...MEMBERSHIP_ADMIN, moduleRoles: [] });
        const ask = () => getTenantServerContext({ tenantSlug: 'acme-corp', userId: 'user-1', ssoTenantId: null, signInMethod: null, entraGateDeniedTenantIds: null, mfa: {}, pathname: null });
        expect((await ask()).readOnlyModules).toEqual([]);
        mockAccess.mockResolvedValueOnce({ full: ['CRM'], readOnly: ['PM'] });
        expect((await ask()).readOnlyModules).toEqual(['PM']);
    });

    it('returns correct editor permissions', async () => {
        mockPrisma.tenant.findUnique.mockResolvedValue(TENANT);
        mockPrisma.tenantMembership.findUnique.mockResolvedValue(MEMBERSHIP_EDITOR);

        const ctx = await getTenantServerContext({
            tenantSlug: 'acme-corp',
            userId: 'user-1',
            ssoTenantId: null, signInMethod: null, entraGateDeniedTenantIds: null, mfa: {}, pathname: null,
        });

        expect(ctx.role).toBe('EDITOR');
        expect(ctx.permissions.canWrite).toBe(true);
        expect(ctx.permissions.canAdmin).toBe(false);
    });

    it('throws for unknown tenant slug', async () => {
        mockPrisma.tenant.findUnique.mockResolvedValue(null);

        await expect(
            getTenantServerContext({ tenantSlug: 'ghost', userId: 'user-1', ssoTenantId: null, signInMethod: null, entraGateDeniedTenantIds: null, mfa: {}, pathname: null })
        ).rejects.toThrow('Tenant not found');
    });

    it('throws for non-member user', async () => {
        mockPrisma.tenant.findUnique.mockResolvedValue(TENANT);
        mockPrisma.tenantMembership.findUnique.mockResolvedValue(null);

        await expect(
            getTenantServerContext({ tenantSlug: 'acme-corp', userId: 'outsider', ssoTenantId: null, signInMethod: null, entraGateDeniedTenantIds: null, mfa: {}, pathname: null })
        ).rejects.toThrow('Not a member of this tenant');
    });

    it('throws for deactivated member', async () => {
        mockPrisma.tenant.findUnique.mockResolvedValue(TENANT);
        mockPrisma.tenantMembership.findUnique.mockResolvedValue(MEMBERSHIP_DEACTIVATED);

        await expect(
            getTenantServerContext({ tenantSlug: 'acme-corp', userId: 'user-1', ssoTenantId: null, signInMethod: null, entraGateDeniedTenantIds: null, mfa: {}, pathname: null })
        ).rejects.toThrow(/deactivated/i);
    });

    it('returns plain serializable object (no Prisma model types)', async () => {
        mockPrisma.tenant.findUnique.mockResolvedValue(TENANT);
        mockPrisma.tenantMembership.findUnique.mockResolvedValue(MEMBERSHIP_ADMIN);

        const ctx = await getTenantServerContext({
            tenantSlug: 'acme-corp',
            userId: 'user-1',
            ssoTenantId: null, signInMethod: null, entraGateDeniedTenantIds: null, mfa: {}, pathname: null,
        });

        // The tenant field must be a plain object, not a Prisma model.
        // It should only contain id, slug, name — no createdAt, updatedAt, etc.
        const tenantKeys = Object.keys(ctx.tenant).sort();
        expect(tenantKeys).toEqual(['currencySymbol', 'id', 'name', 'slug']);

        // Should be JSON-safe (no Date objects or circular refs)
        expect(() => JSON.stringify(ctx)).not.toThrow();
    });

    it('includes appPermissions for ADMIN', async () => {
        mockPrisma.tenant.findUnique.mockResolvedValue(TENANT);
        mockPrisma.tenantMembership.findUnique.mockResolvedValue(MEMBERSHIP_ADMIN);

        const ctx = await getTenantServerContext({
            tenantSlug: 'acme-corp',
            userId: 'user-1',
            ssoTenantId: null, signInMethod: null, entraGateDeniedTenantIds: null, mfa: {}, pathname: null,
        });

        // appPermissions should have the expected shape
        expect(ctx.appPermissions).toBeDefined();
        expect(ctx.appPermissions.controls).toBeDefined();
        expect(ctx.appPermissions.controls.view).toBe(true);
        expect(ctx.appPermissions.admin.manage).toBe(true);
    });

    it('restricts appPermissions for EDITOR (no admin)', async () => {
        mockPrisma.tenant.findUnique.mockResolvedValue(TENANT);
        mockPrisma.tenantMembership.findUnique.mockResolvedValue(MEMBERSHIP_EDITOR);

        const ctx = await getTenantServerContext({
            tenantSlug: 'acme-corp',
            userId: 'user-1',
            ssoTenantId: null, signInMethod: null, entraGateDeniedTenantIds: null, mfa: {}, pathname: null,
        });

        expect(ctx.appPermissions.admin.view).toBe(false);
        expect(ctx.appPermissions.admin.manage).toBe(false);
        expect(ctx.appPermissions.controls.view).toBe(true);
        expect(ctx.appPermissions.controls.edit).toBe(true);
    });
});
