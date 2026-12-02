/**
 * #6042 — `getExternalAuditCtx`, the External auditor namespace's context
 * builder: a person only, an External auditor only, and the grant read fresh
 * on every call onto `ctx.externalAudit`.
 */
const sessionMock = jest.fn();
let membershipRole = 'EXTERNAL_AUDITOR';

jest.mock('@/lib/auth', () => ({
    __esModule: true,
    getSessionOrThrow: () => sessionMock(),
}));

jest.mock('@/lib/tenant-context', () => {
    const actual = jest.requireActual('@/lib/tenant-context');
    return {
        ...actual,
        resolveTenantContext: jest.fn(async () => ({
            tenant: { id: 'tenant-a', slug: 'alpha', name: 'alpha', currencySymbol: '€' },
            membership: { id: 'mem-1', role: membershipRole, status: 'ACTIVE' },
            role: membershipRole,
            customRole: null,
            permissions: actual.computePermissions(membershipRole),
            appPermissions: {},
        })),
    };
});

jest.mock('@/lib/prisma', () => {
    const prisma = {
        tenantSecuritySettings: { findUnique: jest.fn(async () => null) },
        tenantIdentityProvider: { findMany: jest.fn(async () => []) },
    };
    return { __esModule: true, default: prisma, prisma };
});

jest.mock('@/lib/observability/context', () => ({
    __esModule: true,
    mergeRequestContext: () => undefined,
    getRequestContext: () => null,
    setRequestContext: () => undefined,
}));

const resolveMock = jest.fn();
jest.mock('@/lib/external-audit/authority', () => {
    const actual = jest.requireActual('@/lib/external-audit/authority');
    return { ...actual, resolveExternalAuditAuthority: (...args: unknown[]) => resolveMock(...args) };
});

import { NextRequest } from 'next/server';
import { NOT_EXTERNAL_AUDITOR, getExternalAuditCtx } from '@/app-layer/context';
import { EMPTY_EXTERNAL_AUDIT_AUTHORITY } from '@/lib/external-audit/authority';

beforeEach(() => {
    membershipRole = 'EXTERNAL_AUDITOR';
    sessionMock.mockReset();
    sessionMock.mockResolvedValue({
        userId: 'user-1',
        tenantId: 'tenant-a',
        role: 'EXTERNAL_AUDITOR',
        ssoTenantId: null,
        signInMethod: 'credentials',
    });
    resolveMock.mockReset();
    resolveMock.mockResolvedValue(EMPTY_EXTERNAL_AUDIT_AUTHORITY);
});

describe('getExternalAuditCtx', () => {
    it('refuses an API key before reading a session', async () => {
        const req = new NextRequest('http://localhost/api/t/alpha/external-audit/x', {
            headers: { authorization: 'Bearer iflk_abc' },
        });
        await expect(getExternalAuditCtx({ tenantSlug: 'alpha' }, req)).rejects.toMatchObject({ status: 403 });
        expect(sessionMock).not.toHaveBeenCalled();
        expect(resolveMock).not.toHaveBeenCalled();
    });

    it.each(['OWNER', 'ADMIN', 'EDITOR', 'READER', 'AUDITOR', 'AI_ADMIN'])(
        'refuses a %s membership without reading a grant',
        async (role) => {
            membershipRole = role;
            await expect(getExternalAuditCtx({ tenantSlug: 'alpha' })).rejects.toMatchObject({
                status: 403,
                message: NOT_EXTERNAL_AUDITOR,
            });
            expect(resolveMock).not.toHaveBeenCalled();
        },
    );

    it('loads the grant for the membership onto the context, fresh each call', async () => {
        const ctx = await getExternalAuditCtx({ tenantSlug: 'alpha' });
        expect(ctx.role).toBe('EXTERNAL_AUDITOR');
        expect(ctx.tenantId).toBe('tenant-a');
        expect(ctx.externalAudit).toBe(EMPTY_EXTERNAL_AUDIT_AUTHORITY);
        expect(resolveMock).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ tenantId: 'tenant-a', membershipId: 'mem-1' }),
        );
        await getExternalAuditCtx({ tenantSlug: 'alpha' });
        expect(resolveMock).toHaveBeenCalledTimes(2);
    });
});
