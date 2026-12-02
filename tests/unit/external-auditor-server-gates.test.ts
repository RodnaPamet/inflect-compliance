/**
 * The server gates refuse an EXTERNAL_AUDITOR the product's own contexts
 * (#6041, auditor step 12). The edge pre-filters
 * (`external-auditor-edge-allowlist.test.ts`); these hold when the edge could
 * not read the role (a capped claim) or was routed around:
 *
 *   - `getTenantCtx`: an API request gets a 403 naming `EXTERNAL_AUDITOR_SCOPE`,
 *     a page is sent to the namespace home; the MFA challenge and enrolment
 *     APIs stay reachable, by the request's own path;
 *   - `getLegacyCtx`: refused outright, MFA included;
 *   - the `(app)` frame: refuses the role on every page but this tenant's two
 *     MFA pages, read from the path the middleware stamped, and fails closed
 *     when the path is missing.
 *
 * Every other role is unchanged.
 */
const sessionMock = jest.fn();
jest.mock('@/lib/auth', () => ({
    __esModule: true,
    getSessionOrThrow: () => sessionMock(),
}));

let membershipRole = 'EXTERNAL_AUDITOR';
jest.mock('@/lib/tenant-context', () => {
    const actual = jest.requireActual('@/lib/tenant-context');
    return {
        ...actual,
        resolveTenantContext: jest.fn(async (params: { tenantSlug?: string; tenantId?: string }) => ({
            tenant: { id: 'tenant-a', slug: params.tenantSlug ?? 'acme', name: 'acme', currencySymbol: '€' },
            membership: { role: membershipRole, status: 'ACTIVE' },
            role: membershipRole,
            customRole: null,
            permissions: actual.computePermissions(membershipRole),
            appPermissions: {},
        })),
    };
});
jest.mock('@/lib/prisma', () => {
    const prisma = {
        tenantSecuritySettings: { findUnique: jest.fn(async () => null), findMany: jest.fn(async () => []) },
        userMfaEnrollment: { findMany: jest.fn(async () => []) },
        userSession: { findUnique: jest.fn(async () => null) },
        tenantIdentityProvider: { findMany: jest.fn(async () => []) },
    };
    return { __esModule: true, default: prisma, prisma };
});
jest.mock('@/lib/security/session-tracker', () => ({
    currentSessionIdOf: jest.fn(async () => 'sess-1'),
    currentSessionIdFromCookies: jest.fn(async () => 'sess-1'),
}));
const redirectMock = jest.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
});
jest.mock('next/navigation', () => ({ redirect: (url: string) => redirectMock(url) }));
let stampedPath: string | null = null;
jest.mock('next/headers', () => ({
    headers: async () => new Headers(stampedPath === null ? {} : { 'x-inflect-pathname': stampedPath }),
}));
jest.mock('@/lib/observability/context', () => ({
    __esModule: true,
    mergeRequestContext: () => undefined,
    getRequestContext: () => null,
    setRequestContext: () => undefined,
}));

import { NextRequest } from 'next/server';
import { EXTERNAL_AUDITOR_SCOPE, getLegacyCtx, getTenantCtx } from '@/app-layer/context';
import { PATHNAME_HEADER } from '@/lib/auth/guard';
import { appFrameRefusesViewer, isOwnMfaPage } from '@/lib/server/external-auditor-frame.server';

const api = (path: string) => new NextRequest(`http://localhost${path}`);

beforeEach(() => {
    membershipRole = 'EXTERNAL_AUDITOR';
    stampedPath = null;
    redirectMock.mockClear();
    sessionMock.mockResolvedValue({
        userId: 'user-1',
        tenantId: 'tenant-a',
        email: 'auditor@example.com',
        role: 'EXTERNAL_AUDITOR',
        ssoTenantId: null,
        signInMethod: 'password',
        entraGateDeniedTenantIds: [],
        membershipTenantIds: undefined,
        mfaPendingTenantIds: [],
    });
});

describe('getTenantCtx', () => {
    it('refuses an API request with a 403 naming the scope', async () => {
        await expect(getTenantCtx({ tenantSlug: 'acme' }, api('/api/t/acme/controls'))).rejects.toMatchObject({
            status: 403,
            message: EXTERNAL_AUDITOR_SCOPE,
        });
    });

    it('refuses its future namespace too: Step 14 reads that through its own builder', async () => {
        await expect(
            getTenantCtx({ tenantSlug: 'acme' }, api('/api/t/acme/external-audit/evidence')),
        ).rejects.toMatchObject({ status: 403 });
    });

    it('sends a page to the namespace home', async () => {
        await expect(getTenantCtx({ tenantSlug: 'acme' })).rejects.toThrow('NEXT_REDIRECT /t/acme/external-audit');
    });

    it('keeps the MFA challenge and enrolment APIs reachable, and nothing else under security/mfa', async () => {
        await expect(
            getTenantCtx({ tenantSlug: 'acme' }, api('/api/t/acme/security/mfa/enroll')),
        ).resolves.toMatchObject({ role: 'EXTERNAL_AUDITOR' });
        await expect(
            getTenantCtx({ tenantSlug: 'acme' }, api('/api/t/acme/security/mfa/challenge/verify')),
        ).resolves.toMatchObject({ role: 'EXTERNAL_AUDITOR' });
        await expect(
            getTenantCtx({ tenantSlug: 'acme' }, api('/api/t/acme/security/mfa/policy')),
        ).rejects.toMatchObject({ status: 403 });
    });

    it.each(['OWNER', 'ADMIN', 'EDITOR', 'READER', 'AUDITOR', 'AI_ADMIN'])('%s is unchanged', async (role) => {
        membershipRole = role;
        await expect(getTenantCtx({ tenantSlug: 'acme' }, api('/api/t/acme/controls'))).resolves.toMatchObject({ role });
        await expect(getTenantCtx({ tenantSlug: 'acme' })).resolves.toMatchObject({ role });
    });
});

describe('getLegacyCtx', () => {
    it('refuses the role outright, the MFA paths included (they are tenant-scoped)', async () => {
        await expect(getLegacyCtx(api('/api/controls'))).rejects.toMatchObject({ status: 403, message: EXTERNAL_AUDITOR_SCOPE });
        await expect(getLegacyCtx()).rejects.toMatchObject({ status: 403 });
    });

    it('is unchanged for an EDITOR', async () => {
        membershipRole = 'EDITOR';
        await expect(getLegacyCtx(api('/api/controls'))).resolves.toMatchObject({ role: 'EDITOR' });
    });
});

describe('the (app) frame', () => {
    const viewer = (role: string) => ({
        userId: 'user-1',
        tenantSlug: 'acme',
        memberships: [{ slug: 'acme', role }],
    });

    it('refuses the role on a product page', async () => {
        stampedPath = '/t/acme/dashboard';
        expect(await appFrameRefusesViewer(viewer('EXTERNAL_AUDITOR'))).toBe(true);
    });

    it("admits it to this tenant's two MFA pages only", async () => {
        for (const p of ['/t/acme/auth/mfa', '/t/acme/security/mfa']) {
            stampedPath = p;
            expect(await appFrameRefusesViewer(viewer('EXTERNAL_AUDITOR'))).toBe(false);
        }
        stampedPath = '/t/beta/auth/mfa';
        expect(await appFrameRefusesViewer(viewer('EXTERNAL_AUDITOR'))).toBe(true);
    });

    it('fails closed when no path was stamped', async () => {
        stampedPath = null;
        expect(await appFrameRefusesViewer(viewer('EXTERNAL_AUDITOR'))).toBe(true);
    });

    it('reads the role from the database when the claim has no entry for the tenant', async () => {
        stampedPath = '/t/acme/dashboard';
        expect(await appFrameRefusesViewer({ userId: 'user-1', tenantSlug: 'acme', memberships: [] })).toBe(true);
        membershipRole = 'EDITOR';
        expect(await appFrameRefusesViewer({ userId: 'user-1', tenantSlug: 'acme', memberships: [] })).toBe(false);
    });

    it.each(['OWNER', 'ADMIN', 'EDITOR', 'READER', 'AUDITOR', 'AI_ADMIN'])('%s is never refused', async (role) => {
        stampedPath = '/t/acme/dashboard';
        expect(await appFrameRefusesViewer(viewer(role))).toBe(false);
    });

    it('the header it reads is the one the middleware stamps', () => {
        expect(PATHNAME_HEADER).toBe('x-inflect-pathname');
        expect(isOwnMfaPage('/t/acme/auth/mfa', 'acme')).toBe(true);
        expect(isOwnMfaPage('/t/acme/auth/mfa-x', 'acme')).toBe(false);
        expect(isOwnMfaPage(undefined, 'acme')).toBe(false);
    });
});
