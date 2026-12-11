/**
 * The server gates refuse a CLIENT the product's own contexts (Infleqt Audit
 * 2a, #6231). The edge pre-filters (`client-edge-allowlist.test.ts`); these
 * hold when the edge could not read the role (a capped claim) or was routed
 * around:
 *
 *   - `getTenantCtx`: an API request gets a 403 naming `CLIENT_SCOPE`, a page is
 *     sent to the namespace home; the MFA APIs stay reachable;
 *   - `getLegacyCtx`: refused outright, MFA included;
 *   - the `(app)` frame: sends the role to its own home from every page but
 *     this tenant's two MFA pages, and fails closed when the path is missing;
 *   - `getClientCtx`, the namespace's own builder: admits a CLIENT in an audit
 *     firm's workspace only, and refuses every other role, an API key and a
 *     workspace outside the audit edition.
 *
 * Every other role is unchanged.
 */
const sessionMock = jest.fn();
jest.mock('@/lib/auth', () => ({
    __esModule: true,
    getSessionOrThrow: () => sessionMock(),
}));

let membershipRole = 'CLIENT';
let orgEdition = 'COMPLIANCE';
let clientLevel: string | null | undefined = 'CONTRIBUTOR';
jest.mock('@/lib/tenant-context', () => {
    const actual = jest.requireActual('@/lib/tenant-context');
    return {
        ...actual,
        resolveTenantContext: jest.fn(async (params: { tenantSlug?: string; tenantId?: string }) => ({
            tenant: { id: 'tenant-a', slug: params.tenantSlug ?? 'acme', name: 'acme', currencySymbol: '€', organizationId: 'org-1' },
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
        organization: { findUnique: jest.fn(async () => ({ productEdition: orgEdition })) },
        tenantMembership: { findFirst: jest.fn(async () => (clientLevel === undefined ? null : { clientLevel })) },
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
import { CLIENT_LEVEL_UNREADABLE, CLIENT_SCOPE, NOT_CLIENT, getClientCtx, getLegacyCtx, getTenantCtx } from '@/app-layer/context';
import { appFrameRefusalHome } from '@/lib/server/external-auditor-frame.server';

const api = (path: string) => new NextRequest(`http://localhost${path}`);

beforeEach(() => {
    membershipRole = 'CLIENT';
    clientLevel = 'CONTRIBUTOR';
    orgEdition = 'COMPLIANCE';
    stampedPath = null;
    redirectMock.mockClear();
    sessionMock.mockResolvedValue({
        userId: 'user-1',
        tenantId: 'tenant-a',
        email: 'client@example.com',
        role: 'CLIENT',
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
            message: CLIENT_SCOPE,
        });
    });

    it('refuses its own namespace too: that is read through its own builder', async () => {
        await expect(getTenantCtx({ tenantSlug: 'acme' }, api('/api/t/acme/client/requests'))).rejects.toMatchObject({
            status: 403,
        });
    });

    it('sends a page to the namespace home', async () => {
        await expect(getTenantCtx({ tenantSlug: 'acme' })).rejects.toThrow('NEXT_REDIRECT /t/acme/client');
    });

    it('keeps the MFA challenge and enrolment APIs reachable, and nothing else under security/mfa', async () => {
        await expect(
            getTenantCtx({ tenantSlug: 'acme' }, api('/api/t/acme/security/mfa/enroll')),
        ).resolves.toMatchObject({ role: 'CLIENT' });
        await expect(
            getTenantCtx({ tenantSlug: 'acme' }, api('/api/t/acme/security/mfa/challenge/verify')),
        ).resolves.toMatchObject({ role: 'CLIENT' });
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
        await expect(getLegacyCtx(api('/api/controls'))).rejects.toMatchObject({ status: 403, message: CLIENT_SCOPE });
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

    it('sends the role to its own home from a product page', async () => {
        stampedPath = '/t/acme/dashboard';
        expect(await appFrameRefusalHome(viewer('CLIENT'))).toBe('/t/acme/client');
    });

    it('sends an External auditor to its own home, not the Client\'s', async () => {
        stampedPath = '/t/acme/dashboard';
        expect(await appFrameRefusalHome(viewer('EXTERNAL_AUDITOR'))).toBe('/t/acme/external-audit');
    });

    it("admits it to this tenant's two MFA pages only", async () => {
        for (const p of ['/t/acme/auth/mfa', '/t/acme/security/mfa']) {
            stampedPath = p;
            expect(await appFrameRefusalHome(viewer('CLIENT'))).toBeNull();
        }
        stampedPath = '/t/beta/auth/mfa';
        expect(await appFrameRefusalHome(viewer('CLIENT'))).toBe('/t/acme/client');
    });

    it('fails closed when no path was stamped', async () => {
        stampedPath = null;
        expect(await appFrameRefusalHome(viewer('CLIENT'))).toBe('/t/acme/client');
    });

    it('reads the role from the database when the claim has no entry for the tenant', async () => {
        stampedPath = '/t/acme/dashboard';
        expect(await appFrameRefusalHome({ userId: 'user-1', tenantSlug: 'acme', memberships: [] })).toBe('/t/acme/client');
        membershipRole = 'EDITOR';
        expect(await appFrameRefusalHome({ userId: 'user-1', tenantSlug: 'acme', memberships: [] })).toBeNull();
    });

    it.each(['OWNER', 'ADMIN', 'EDITOR', 'READER', 'AUDITOR', 'AI_ADMIN'])('%s is never refused', async (role) => {
        stampedPath = '/t/acme/dashboard';
        expect(await appFrameRefusalHome(viewer(role))).toBeNull();
    });
});

describe('getClientCtx, the namespace\'s own builder', () => {
    it('admits a CLIENT in an audit firm\'s workspace', async () => {
        orgEdition = 'AUDIT';
        await expect(getClientCtx({ tenantSlug: 'acme' })).resolves.toMatchObject({ role: 'CLIENT', tenantId: 'tenant-a' });
    });

    it.each(['MANAGER', 'CONTRIBUTOR'])('carries the membership\'s level (%s) on ctx.client, read fresh', async (level) => {
        orgEdition = 'AUDIT';
        clientLevel = level;
        await expect(getClientCtx({ tenantSlug: 'acme' })).resolves.toMatchObject({ client: { level } });
    });

    it.each([
        ['no ACTIVE membership row', undefined],
        ['no level', null],
        ['a level this build does not know', 'OBSERVER'],
    ])('refuses a CLIENT with %s (CLIENT_LEVEL_UNREADABLE), never guessing a level', async (_label, level) => {
        orgEdition = 'AUDIT';
        clientLevel = level as string | null | undefined;
        await expect(getClientCtx({ tenantSlug: 'acme' })).rejects.toMatchObject({
            status: 403,
            message: CLIENT_LEVEL_UNREADABLE,
        });
    });

    it('refuses a CLIENT membership outside the audit edition', async () => {
        await expect(getClientCtx({ tenantSlug: 'acme' })).rejects.toMatchObject({ status: 403, message: 'NOT_IN_EDITION' });
    });

    it.each(['OWNER', 'ADMIN', 'EDITOR', 'READER', 'AUDITOR', 'AI_ADMIN', 'EXTERNAL_AUDITOR'])('refuses %s', async (role) => {
        orgEdition = 'AUDIT';
        membershipRole = role;
        await expect(getClientCtx({ tenantSlug: 'acme' })).rejects.toMatchObject({ status: 403, message: NOT_CLIENT });
    });

    it('refuses an API key before reading anything', async () => {
        orgEdition = 'AUDIT';
        sessionMock.mockClear();
        const keyed = new NextRequest('http://localhost/api/t/acme/client/requests', {
            headers: { authorization: 'Bearer iflk_test' },
        });
        await expect(getClientCtx({ tenantSlug: 'acme' }, keyed)).rejects.toMatchObject({ status: 403, message: NOT_CLIENT });
        expect(sessionMock).not.toHaveBeenCalled();
    });
});
