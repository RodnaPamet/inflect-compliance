/**
 * A session whose primary workspace still wants its MFA code reaches nothing,
 * at every DB-backed gate and not only at the edge: `getTenantCtx`,
 * `getLegacyCtx`, `getTenantServerContext` (the tenant layout), `getOrgCtx` and
 * `getOrgServerContext` (the organization layout). An organization also waits
 * for every other workspace the session still owes a code to, as the edge has it
 * wait. The challenge and enrolment stay reachable, and each refusal is paired
 * with the same call admitted once the code is given.
 *
 * The last block is the address: an Infleqt Audit one sends an ordinary
 * workspace's pages to the main product, asked before the code is.
 */
const sessionMock = jest.fn();
jest.mock('@/lib/auth', () => ({
    __esModule: true,
    getSessionOrThrow: () => sessionMock(),
}));

const TENANTS: Record<string, { id: string; slug: string }> = {
    alpha: { id: 'tenant-a', slug: 'alpha' },
    beta: { id: 'tenant-b', slug: 'beta' },
    far: { id: 'tenant-far', slug: 'far' },
};
jest.mock('@/lib/tenant-context', () => {
    const actual = jest.requireActual('@/lib/tenant-context');
    return {
        ...actual,
        resolveTenantContext: jest.fn(async (params: { tenantSlug?: string; tenantId?: string }) => {
            const tenant = params.tenantSlug
                ? TENANTS[params.tenantSlug]
                : Object.values(TENANTS).find((t) => t.id === params.tenantId);
            return {
                tenant: { ...tenant, name: tenant!.slug, currencySymbol: '€' },
                membership: { role: 'EDITOR', status: 'ACTIVE' },
                role: 'EDITOR',
                customRole: null,
                permissions: actual.computePermissions('EDITOR'),
                appPermissions: {},
            };
        }),
    };
});

const db = {
    policies: {} as Record<string, string>,
    passes: [] as string[],
    /** The person's memberships the capped claim does not name. */
    pastTheClaim: [] as Array<{ tenantId: string; role: string; tenant: { slug: string } }>,
    /** The person's workspaces with their editions, as the audit address reads them. */
    destinations: [] as Array<{ role: string; tenant: { id: string; slug: string; name: string; organization: { productEdition: string } | null } }>,
    orgEdition: null as string | null,
};
jest.mock('@/lib/prisma', () => {
    const prisma = {
        tenantSecuritySettings: {
            findUnique: jest.fn(async () => null),
            findMany: jest.fn(async ({ where }: { where: { tenantId: { in: string[] } } }) =>
                where.tenantId.in
                    .filter((id) => db.policies[id])
                    .map((tenantId) => ({ tenantId, mfaPolicy: db.policies[tenantId] })),
            ),
        },
        userMfaEnrollment: { findMany: jest.fn(async () => []) },
        userPasskey: { findMany: jest.fn(async () => []) },
        tenantMembership: {
            findMany: jest.fn(async ({ where, include }: { where?: { status?: string }; include?: object } = {}) =>
                include ? (where?.status === 'ACTIVE' ? db.destinations : []) : db.pastTheClaim,
            ),
        },
        userSession: {
            findUnique: jest.fn(async () => ({ userId: 'user-1', mfaPassedTenantIds: db.passes })),
        },
        organization: { findUnique: jest.fn(async () => ({ id: 'org-o', slug: 'omega', name: 'Omega', productEdition: db.orgEdition ?? 'COMPLIANCE' })) },
        orgMembership: { findUnique: jest.fn(async () => ({ role: 'ORG_ADMIN' })), findMany: jest.fn(async () => []) },
        tenantIdentityProvider: { findMany: jest.fn(async () => []) },
    };
    return { __esModule: true, default: prisma, prisma };
});
jest.mock('@/lib/security/session-tracker', () => ({
    currentSessionIdOf: jest.fn(async () => 'sess-1'),
    currentSessionIdFromCookies: jest.fn(async () => 'sess-1'),
}));
jest.mock('next/navigation', () => ({
    redirect: (url: string) => {
        throw new Error(`NEXT_REDIRECT ${url}`);
    },
    notFound: () => {
        throw new Error('NEXT_NOT_FOUND');
    },
}));
let stampedPath: string | null = null;
let host = 'app.example.com';
jest.mock('next/headers', () => ({
    headers: async () => new Headers({ host, ...(stampedPath ? { 'x-inflect-pathname': stampedPath } : {}) }),
}));
jest.mock('next/cache', () => ({ unstable_noStore: () => undefined }));
const authMock = jest.fn();
jest.mock('@/auth', () => ({ __esModule: true, auth: () => authMock() }));
jest.mock('@/lib/entitlements-server', () => ({ getTenantPlan: jest.fn(async () => null) }));
jest.mock('@/lib/tenant-context-provider', () => ({ TenantProvider: () => null }));
jest.mock('@/components/command-palette/PaletteScopeBridge', () => ({ PaletteScopeBridge: () => null }));
jest.mock('@/components/command-palette', () => ({ CommandPaletteTopBarButton: () => null }));
jest.mock('@/components/layout/AppShell', () => ({ AppShell: () => null }));
jest.mock('@/components/layout/ClientProviders', () => ({ ClientProviders: () => null }));
jest.mock('@/lib/org-context-provider', () => ({ OrgProvider: () => null }));
jest.mock('@/lib/server/org-modules.server', () => ({ orgModuleFlags: jest.fn(async () => ({})), moduleFlagsAdmittedByEdition: (held: unknown) => held }));
jest.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key, getLocale: async () => 'en' }));
jest.mock('@/lib/observability/context', () => ({
    __esModule: true,
    mergeRequestContext: () => undefined,
    getRequestContext: () => null,
    setRequestContext: () => undefined,
}));

import { NextRequest } from 'next/server';
import { getLegacyCtx, getOrgCtx, getTenantCtx } from '@/app-layer/context';
import { WORKSPACE_MFA_REQUIRED } from '@/lib/auth/workspace-mfa';
import prisma from '@/lib/prisma';
import TenantLayout from '@/app/t/[tenantSlug]/layout';
import OrgLayout from '@/app/org/[orgSlug]/layout';

interface Owes {
    primary?: boolean;
    others?: string[];
    truncated?: boolean;
}

const MEMBERSHIPS = [
    { slug: 'alpha', role: 'EDITOR', tenantId: 'tenant-a' },
    { slug: 'beta', role: 'EDITOR', tenantId: 'tenant-b' },
];

/** The same session, as the API builders and as the layouts read it. Alpha is the primary. */
function signedIn({ primary = false, others = [], truncated = false }: Owes) {
    sessionMock.mockResolvedValue({
        userId: 'user-1',
        tenantId: 'tenant-a',
        email: 'member@example.com',
        role: 'EDITOR',
        ssoTenantId: null,
        signInMethod: 'credentials',
        entraGateDeniedTenantIds: [],
        membershipTenantIds: MEMBERSHIPS.map((m) => m.tenantId),
        membershipsTruncated: truncated,
        mfaPending: primary,
        mfaPendingTenantIds: others,
        mfaChallengeSlug: primary ? 'alpha' : others.length > 0 ? 'beta' : null,
    });
    authMock.mockResolvedValue({
        user: {
            id: 'user-1',
            email: 'member@example.com',
            tenantId: 'tenant-a',
            role: 'EDITOR',
            ssoTenantId: null,
            signInMethod: 'credentials',
            entraGateDeniedTenantIds: [],
            memberships: MEMBERSHIPS,
            membershipsTruncated: truncated,
            mfaPending: primary,
            mfaPendingTenantIds: others,
        },
    });
}

const api = (path: string) => new NextRequest(`http://localhost${path}`);
const tenantPage = (tenantSlug: string, path: string | null) => {
    stampedPath = path;
    return TenantLayout({ children: null, params: Promise.resolve({ tenantSlug }) });
};
const orgPage = () => OrgLayout({ children: null, params: Promise.resolve({ orgSlug: 'omega' }) });

const REFUSED = { status: 403, message: WORKSPACE_MFA_REQUIRED };

beforeEach(() => {
    sessionMock.mockReset();
    authMock.mockReset();
    stampedPath = null;
    db.policies = {};
    db.passes = [];
    db.pastTheClaim = [];
    db.destinations = [];
    db.orgEdition = null;
    host = 'app.example.com';
});

describe('the primary workspace still wants its code', () => {
    beforeEach(() => signedIn({ primary: true }));

    it.each(['alpha', 'beta'])('refuses the API of %s', async (tenantSlug) => {
        await expect(getTenantCtx({ tenantSlug }, api(`/api/t/${tenantSlug}/controls`))).rejects.toMatchObject(REFUSED);
    });

    it('refuses a flat API that takes the workspace from the session', async () => {
        await expect(getLegacyCtx(api('/api/controls'))).rejects.toMatchObject(REFUSED);
    });

    it('refuses the organization API, before the organization is looked up', async () => {
        (prisma.organization.findUnique as jest.Mock).mockClear();
        await expect(getOrgCtx({ orgSlug: 'omega' }, api('/api/org/omega/tenants'))).rejects.toMatchObject(REFUSED);
        await expect(orgPage()).rejects.toThrow('NEXT_REDIRECT');
        expect(prisma.organization.findUnique).not.toHaveBeenCalled();
    });

    it.each(['alpha', 'beta'])("sends a page of %s that builds a context to the primary's challenge", async (tenantSlug) => {
        await expect(getTenantCtx({ tenantSlug })).rejects.toThrow('NEXT_REDIRECT /t/alpha/auth/mfa');
    });

    it.each(['alpha', 'beta'])("sends the layout of %s to the primary's challenge", async (tenantSlug) => {
        await expect(tenantPage(tenantSlug, `/t/${tenantSlug}/dashboard`)).rejects.toThrow(
            'NEXT_REDIRECT /t/alpha/auth/mfa',
        );
    });

    it('sends an organization page to the challenge', async () => {
        await expect(orgPage()).rejects.toThrow('NEXT_REDIRECT /t/alpha/auth/mfa');
    });

    it('refuses the layout when no path was stamped on the request', async () => {
        await expect(tenantPage('alpha', null)).rejects.toThrow('NEXT_REDIRECT /t/alpha/auth/mfa');
    });

    it('keeps the challenge and enrolment reachable, as pages and as APIs', async () => {
        await expect(tenantPage('alpha', '/t/alpha/auth/mfa')).resolves.toBeTruthy();
        await expect(tenantPage('alpha', '/t/alpha/security/mfa')).resolves.toBeTruthy();
        await expect(
            getTenantCtx({ tenantSlug: 'alpha' }, api('/api/t/alpha/security/mfa/enroll/start')),
        ).resolves.toMatchObject({ tenantId: 'tenant-a' });
    });
});

describe('another workspace still wants its code', () => {
    beforeEach(() => signedIn({ others: ['tenant-b'] }));

    it('holds that workspace alone, and every organization', async () => {
        await expect(getTenantCtx({ tenantSlug: 'beta' }, api('/api/t/beta/controls'))).rejects.toMatchObject(REFUSED);
        await expect(tenantPage('beta', '/t/beta/dashboard')).rejects.toThrow('NEXT_REDIRECT /t/beta/auth/mfa');
        await expect(getOrgCtx({ orgSlug: 'omega' }, api('/api/org/omega/tenants'))).rejects.toMatchObject(REFUSED);
        await expect(orgPage()).rejects.toThrow('NEXT_REDIRECT /t/beta/auth/mfa');
    });

    it('leaves the primary and its flat APIs open', async () => {
        await expect(getTenantCtx({ tenantSlug: 'alpha' }, api('/api/t/alpha/controls'))).resolves.toBeTruthy();
        await expect(getLegacyCtx(api('/api/controls'))).resolves.toBeTruthy();
        await expect(tenantPage('alpha', '/t/alpha/dashboard')).resolves.toBeTruthy();
    });
});

describe('a workspace past the capped membership claim', () => {
    beforeEach(() => {
        signedIn({});
        db.policies = { 'tenant-far': 'REQUIRED' };
    });

    it('is asked by the layout too, and admits the session that passed its challenge', async () => {
        await expect(tenantPage('far', '/t/far/dashboard')).rejects.toThrow('NEXT_REDIRECT /t/far/auth/mfa');
        await expect(tenantPage('far', '/t/far/auth/mfa')).resolves.toBeTruthy();
        db.passes = ['tenant-far'];
        await expect(tenantPage('far', '/t/far/dashboard')).resolves.toBeTruthy();
    });

    it('holds an organization page at its challenge while the claim is cut short', async () => {
        signedIn({ truncated: true });
        db.pastTheClaim = [{ tenantId: 'tenant-far', role: 'EDITOR', tenant: { slug: 'far' } }];
        await expect(orgPage()).rejects.toThrow('NEXT_REDIRECT /t/far/auth/mfa');
        await expect(getOrgCtx({ orgSlug: 'omega' }, api('/api/org/omega/tenants'))).rejects.toMatchObject(REFUSED);
        db.passes = ['tenant-far'];
        await expect(orgPage()).resolves.toBeTruthy();
    });
});

describe('a session that owes no code', () => {
    it('is admitted at every gate', async () => {
        signedIn({});
        await expect(getTenantCtx({ tenantSlug: 'beta' }, api('/api/t/beta/controls'))).resolves.toBeTruthy();
        await expect(getLegacyCtx(api('/api/controls'))).resolves.toBeTruthy();
        await expect(getOrgCtx({ orgSlug: 'omega' }, api('/api/org/omega/tenants'))).resolves.toBeTruthy();
        await expect(tenantPage('beta', '/t/beta/dashboard')).resolves.toBeTruthy();
        await expect(orgPage()).resolves.toBeTruthy();
    });
});

describe('an Infleqt Audit address', () => {
    const saved = process.env.APP_URL;
    const ordinary = { role: 'EDITOR', tenant: { id: 'tenant-a', slug: 'alpha', name: 'Alpha', organization: null } };
    const client = { role: 'EDITOR', tenant: { id: 'tenant-b', slug: 'beta', name: 'Beta', organization: { productEdition: 'AUDIT' } } };
    beforeEach(() => {
        process.env.APP_URL = 'https://app.example.com/';
        host = 'audit.infleqt.io';
        db.destinations = [ordinary, client];
        signedIn({});
    });
    afterEach(() => {
        if (saved === undefined) delete process.env.APP_URL;
        else process.env.APP_URL = saved;
    });

    it("opens a member's ordinary workspace in the main product, at the same page", async () => {
        await expect(tenantPage('alpha', '/t/alpha/risks/r1')).rejects.toThrow(/^NEXT_REDIRECT https:\/\/app\.example\.com\/t\/alpha\/risks\/r1$/);
        await expect(tenantPage('beta', '/t/beta/dashboard')).resolves.toBeTruthy();
        host = 'app.example.com';
        await expect(tenantPage('alpha', '/t/alpha/risks/r1')).resolves.toBeTruthy();
    });

    it('says nothing about a workspace the person is not in', async () => {
        await expect(tenantPage('far', '/t/far/dashboard')).resolves.toBeTruthy();
    });

    it('keeps the code of the first workspace here for somebody who also has a client', async () => {
        signedIn({ primary: true });
        await expect(tenantPage('alpha', '/t/alpha/auth/mfa')).resolves.toBeTruthy();
        await expect(tenantPage('alpha', '/t/alpha/security/mfa')).resolves.toBeTruthy();
    });

    it('sends somebody with ordinary workspaces only on before the code is asked', async () => {
        signedIn({ primary: true });
        db.destinations = [ordinary];
        await expect(tenantPage('alpha', '/t/alpha/auth/mfa')).rejects.toThrow(/^NEXT_REDIRECT https:\/\/app\.example\.com\/$/);
    });

    it('opens an ordinary organization in the main product, and an audit firm here', async () => {
        stampedPath = '/org/omega/tenants';
        await expect(orgPage()).rejects.toThrow('NEXT_REDIRECT https://app.example.com/org/omega/tenants');
        db.orgEdition = 'AUDIT';
        await expect(orgPage()).resolves.toBeTruthy();
    });
});
