/* eslint-disable @typescript-eslint/no-explicit-any -- a Prisma double and
   hand-built NextAuth tokens; the code under test reads them through its own
   typed paths. */
/**
 * Every workspace a session can reach is asked for its MFA policy, not only
 * the first.
 *
 * Sign-in asked one workspace, the session's primary: the member's OLDEST
 * membership. Someone who joined a workspace that requires MFA after one that
 * does not was never asked for a code there.
 *
 * Now sign-in puts every other workspace that wants a code in
 * `mfaPendingTenantIds`. The edge holds that workspace's paths, and org paths,
 * until its own challenge is passed, and passing it clears that workspace
 * only. See `src/lib/auth/workspace-mfa.ts`.
 */
const db = {
    /** Each workspace's policy. */
    policies: {} as Record<string, string>,
    /** Each session's row: which workspaces that session passed the challenge of. */
    sessionPasses: {} as Record<string, string[]>,
    /** The account's ACTIVE memberships, oldest first. */
    memberships: [] as Array<{ tenantId: string; role: string; tenant: { id: string; slug: string } }>,
};
const BOTH_WORKSPACES = [
    // `alpha` is older, so it is the primary workspace.
    { tenantId: 't-alpha', role: 'EDITOR', tenant: { id: 't-alpha', slug: 'alpha' } },
    { tenantId: 't-beta', role: 'EDITOR', tenant: { id: 't-beta', slug: 'beta' } },
];

jest.mock('@/lib/prisma', () => {
    const prisma: any = {
        user: {
            findUnique: jest.fn(async () => ({
                id: 'user-1',
                sessionVersion: 1,
                passwordHash: 'hash',
                tenantMemberships: db.memberships,
                orgMemberships: [],
            })),
        },
        tenantIdentityProvider: { findMany: jest.fn(async () => []) },
        tenantSecuritySettings: {
            findUnique: jest.fn(async ({ where }: any) => ({
                mfaPolicy: db.policies[where.tenantId] ?? 'DISABLED',
                mfaFailClosed: false,
            })),
            findMany: jest.fn(async ({ where }: any) =>
                (where.tenantId.in as string[])
                    .filter((id) => db.policies[id])
                    .map((tenantId) => ({ tenantId, mfaPolicy: db.policies[tenantId] })),
            ),
        },
        userMfaEnrollment: {
            findUnique: jest.fn(async () => null),
            findMany: jest.fn(async () => []),
        },
        userPasskey: { findMany: jest.fn(async () => []) },
        tenantMembership: {
            // The membership's role: a Client always owes a code (2d).
            findMany: jest.fn(async ({ where }: any) =>
                db.memberships
                    .filter((m) => (where.tenantId.in as string[]).includes(m.tenantId))
                    .map((m) => ({ tenantId: m.tenantId, role: m.role })),
            ),
        },
        userSession: {
            findUnique: jest.fn(async ({ where }: any) =>
                db.sessionPasses[where.sessionId]
                    ? { userId: 'user-1', mfaPassedTenantIds: db.sessionPasses[where.sessionId] }
                    : null,
            ),
        },
    };
    return { __esModule: true, default: prisma, prisma };
});
jest.mock('@/lib/security/session-tracker', () => ({
    recordNewSession: jest.fn(async () => ({ sessionId: 'user-session-1' })),
    verifyAndTouchSession: jest.fn(async () => ({ revoked: false })),
}));

let currentRequest: { cookies: { getAll(): { name: string; value: string }[] }; headers: Headers } | null = null;
jest.mock('next/headers', () => ({
    cookies: async () => ({ getAll: () => currentRequest!.cookies.getAll() }),
    headers: async () => currentRequest!.headers,
}));
jest.mock('../../src/lib/rate-limit/authRateLimit', () => ({
    checkAuthRateLimit: jest.fn().mockResolvedValue({ ok: true }),
}));
jest.mock('../../src/lib/rate-limit/apiReadRateLimit', () => ({
    checkApiReadRateLimit: jest.fn().mockResolvedValue({ ok: true }),
    isApiReadRateLimited: jest.fn().mockReturnValue(false),
    extractTenantSlug: jest.fn().mockReturnValue(null),
}));

import { NextRequest } from 'next/server';
import { decode, encode } from 'next-auth/jwt';
import { authOptions } from '@/auth';
import { GET as nextAuthGet } from '@/app/api/auth/[...nextauth]/route';
import middleware from '../../src/middleware';

const SECRET = process.env.AUTH_SECRET as string;
const COOKIE = 'next-auth.session-token';
const ORIGIN = 'http://localhost:3000';

type JwtCb = NonNullable<NonNullable<typeof authOptions.callbacks>['jwt']>;
const jwtCallback = authOptions.callbacks!.jwt as JwtCb;

const MEMBERSHIPS = [
    { slug: 'alpha', role: 'EDITOR', tenantId: 't-alpha' },
    { slug: 'beta', role: 'EDITOR', tenantId: 't-beta' },
];

// The rules below are each workspace's own policy, so the floor under them
// (`second-factor-floor.ts`) is off here and on in its own section.
const savedFloor = process.env.MFA_REQUIRED_FOR_EVERYONE;
afterAll(() => {
    if (savedFloor === undefined) delete process.env.MFA_REQUIRED_FOR_EVERYONE;
    else process.env.MFA_REQUIRED_FOR_EVERYONE = savedFloor;
});

beforeEach(() => {
    process.env.MFA_REQUIRED_FOR_EVERYONE = '0';
    db.policies = {};
    db.sessionPasses = { 'sess-this': [], 'sess-other': [] };
    db.memberships = BOTH_WORKSPACES;
});

/** A password sign-in through the real `jwt` callback. */
async function signIn() {
    return jwtCallback({
        token: { sub: 'user-1', email: 'member@example.com' } as any,
        user: { id: 'user-1', email: 'member@example.com' } as any,
        account: { provider: 'credentials', type: 'credentials', providerAccountId: 'user-1' } as any,
    } as any);
}

async function cookieFor(claims: Record<string, unknown>): Promise<string> {
    return encode({
        secret: SECRET,
        token: {
            sub: 'user-1',
            userId: 'user-1',
            email: 'member@example.com',
            role: 'EDITOR',
            tenantId: 't-alpha',
            tenantSlug: 'alpha',
            memberships: MEMBERSHIPS,
            orgMemberships: [{ slug: 'holding', role: 'ORG_ADMIN', organizationId: 'org-1' }],
            sessionVersion: 1,
            sessionVersionCheckedAt: Math.floor(Date.now() / 1000),
            mfaPending: false,
            userSessionId: 'sess-this',
            ...claims,
        } as any,
    });
}

/** Where the real middleware sends this request (null = let through). */
async function edge(cookie: string, path: string): Promise<{ status: number; location: string | null }> {
    const res = await middleware(new NextRequest(`${ORIGIN}${path}`, { headers: { cookie: `${COOKIE}=${cookie}` } }));
    const location = res?.headers.get('location');
    return { status: res?.status ?? 200, location: location ? new URL(location).pathname + new URL(location).search : null };
}

describe('sign-in asks every workspace, not only the oldest', () => {
    it('a later workspace that requires MFA is pending, though the first does not', async () => {
        db.policies = { 't-alpha': 'DISABLED', 't-beta': 'REQUIRED' };
        const token = await signIn();
        expect(token.tenantId).toBe('t-alpha');
        expect(token.mfaPending).toBe(false);
        expect(token.mfaPendingTenantIds).toEqual(['t-beta']);
    });

    it('nothing is pending when no other workspace asks for a code', async () => {
        db.policies = { 't-alpha': 'DISABLED', 't-beta': 'OPTIONAL' };
        const token = await signIn();
        expect(token.mfaPendingTenantIds).toEqual([]);
    });
});

describe('the session says when its membership claim was cut short', () => {
    // A server act on the whole account asks the database for the workspaces past the claim.
    it.each([
        [true, true],
        [false, false],
        [undefined, false],
    ])('a claim marked %s reads %s', async (membershipsTruncated, expected) => {
        const session = (await authOptions.callbacks!.session!({
            session: { user: {}, expires: '' },
            token: { userId: 'user-1', memberships: MEMBERSHIPS, membershipsTruncated },
        } as any)) as { user: { membershipsTruncated?: boolean } };
        expect(session.user.membershipsTruncated).toBe(expected);
    });
});

describe.each([
    ['Client', 'CLIENT', 'Infleqt Audit 2d'],
    ['project guest', 'PROJECT_GUEST', 'Islestone module 8.4g'],
])('a %s always owes a code', (_name, role) => {
    const asOutsider = (tenantId: string) =>
        BOTH_WORKSPACES.map((m) => (m.tenantId === tenantId ? { ...m, role } : m));

    it('their primary workspace is pending though its policy is DISABLED', async () => {
        db.policies = { 't-alpha': 'DISABLED', 't-beta': 'DISABLED' };
        db.memberships = asOutsider('t-alpha');
        const token = await signIn();
        expect(token.mfaPending).toBe(true);
        expect(token.mfaPendingTenantIds).toEqual([]);
    });

    it('an OPTIONAL policy with no authenticator still holds them', async () => {
        db.policies = { 't-alpha': 'OPTIONAL', 't-beta': 'DISABLED' };
        db.memberships = asOutsider('t-alpha');
        expect((await signIn()).mfaPending).toBe(true);
    });

    it('their workspace joined later is pending, and the one they work in is not', async () => {
        db.policies = { 't-alpha': 'DISABLED', 't-beta': 'DISABLED' };
        db.memberships = asOutsider('t-beta');
        const token = await signIn();
        expect(token.mfaPending).toBe(false);
        expect(token.mfaPendingTenantIds).toEqual(['t-beta']);
    });

    it('a policy read that fails cannot let them through, primary or not', async () => {
        const prisma = jest.requireMock('@/lib/prisma').prisma;
        db.memberships = asOutsider('t-alpha');
        prisma.tenantSecuritySettings.findUnique.mockRejectedValueOnce(new Error('db down')); // flag read
        prisma.tenantSecuritySettings.findUnique.mockRejectedValueOnce(new Error('db down')); // policy read
        expect((await signIn()).mfaPending).toBe(true);

        db.memberships = asOutsider('t-beta');
        prisma.tenantSecuritySettings.findMany.mockRejectedValueOnce(new Error('db down'));
        expect((await signIn()).mfaPendingTenantIds).toEqual(['t-beta']);
    });

    describe('when the person becomes a Client during the session', () => {
        const refresh = (token: Record<string, unknown>): Promise<any> =>
            jwtCallback({ token: { ...token, userSessionId: 'sess-this' } as any, trigger: 'update' } as any) as Promise<any>;

        it('asks a workspace the session already reached in another role, and the edge holds it', async () => {
            const signedIn: any = await signIn();
            expect(signedIn.mfaPendingTenantIds).toEqual([]);

            db.memberships = asOutsider('t-beta');
            const after = await refresh(signedIn);
            expect(after.mfaPendingTenantIds).toEqual(['t-beta']);
            expect(after.mfaPending).toBe(false);
            const cookie = await cookieFor({
                ...after,
                memberships: [MEMBERSHIPS[0], { ...MEMBERSHIPS[1], role: 'CLIENT' }],
            });
            expect((await edge(cookie, '/t/beta/client')).location).toBe('/t/beta/auth/mfa?next=%2Ft%2Fbeta%2Fclient');
        });

        it('asks when it is the primary workspace', async () => {
            const signedIn: any = await signIn();
            db.memberships = asOutsider('t-alpha');
            const after = await refresh(signedIn);
            expect(after).toMatchObject({ tenantId: 't-alpha', mfaPending: true, mfaPendingTenantIds: [] });
        });

        it('asks a workspace just joined though the policies, or the passes, cannot be read', async () => {
            const prisma = jest.requireMock('@/lib/prisma').prisma;
            db.memberships = [BOTH_WORKSPACES[0]];
            const signedIn: any = await signIn();
            db.memberships = asOutsider('t-beta');
            prisma.tenantSecuritySettings.findMany.mockRejectedValueOnce(new Error('db down'));
            expect((await refresh(signedIn)).mfaPendingTenantIds).toEqual(['t-beta']);

            db.sessionPasses['sess-this'] = ['t-beta'];
            prisma.userSession.findUnique.mockRejectedValue(new Error('db down'));
            try {
                expect((await refresh(signedIn)).mfaPendingTenantIds).toEqual(['t-beta']);
            } finally {
                prisma.userSession.findUnique.mockImplementation(async ({ where }: any) =>
                    db.sessionPasses[where.sessionId]
                        ? { userId: 'user-1', mfaPassedTenantIds: db.sessionPasses[where.sessionId] }
                        : null,
                );
            }
        });

        it("does not ask again once this session gave that workspace's code", async () => {
            const signedIn: any = await signIn();
            db.memberships = asOutsider('t-beta');
            db.sessionPasses['sess-this'] = ['t-beta'];
            expect(await refresh(signedIn)).toMatchObject({ mfaPending: false, mfaPendingTenantIds: [] });
        });
    });

    it('anybody else under DISABLED is still asked nothing', async () => {
        db.policies = { 't-alpha': 'DISABLED', 't-beta': 'DISABLED' };
        const token = await signIn();
        expect(token.mfaPending).toBe(false);
        expect(token.mfaPendingTenantIds).toEqual([]);
    });
});

describe('the edge holds a pending workspace, and only it', () => {
    let cookie: string;
    beforeEach(async () => {
        cookie = await cookieFor({ mfaPendingTenantIds: ['t-beta'] });
    });

    it("sends a page in the pending workspace to that workspace's own challenge", async () => {
        expect((await edge(cookie, '/t/beta/dashboard')).location).toBe('/t/beta/auth/mfa?next=%2Ft%2Fbeta%2Fdashboard');
    });

    it("refuses the pending workspace's API", async () => {
        expect((await edge(cookie, '/api/t/beta/controls')).status).toBe(403);
    });

    it('leaves the workspace that asked for nothing alone', async () => {
        expect((await edge(cookie, '/t/alpha/dashboard')).location).toBeNull();
    });

    it("keeps the pending workspace's challenge and enrolment reachable", async () => {
        expect((await edge(cookie, '/t/beta/auth/mfa')).location).toBeNull();
        expect((await edge(cookie, '/t/beta/security/mfa')).location).toBeNull();
    });

    it('holds org paths too: an org portfolio includes the pending workspace', async () => {
        expect((await edge(cookie, '/org/holding')).location).toBe('/t/beta/auth/mfa?next=%2Forg%2Fholding');
    });

    it("sends a pending PRIMARY to the primary's challenge, whichever workspace was asked for", async () => {
        const primaryPending = await cookieFor({ mfaPending: true, mfaPendingTenantIds: [] });
        expect((await edge(primaryPending, '/t/beta/dashboard')).location).toBe('/t/alpha/auth/mfa?next=%2Ft%2Fbeta%2Fdashboard');
    });
});

describe("passing a workspace's challenge clears that workspace", () => {
    async function refreshed(cookie: string) {
        const req = new NextRequest(`${ORIGIN}/api/auth/session`, { headers: { cookie: `${COOKIE}=${cookie}` } });
        currentRequest = req;
        const res = await nextAuthGet(req, { params: Promise.resolve({ nextauth: ['session'] }) });
        const set = res.headers.getSetCookie().find((c: string) => c.startsWith(`${COOKIE}=`))!;
        return (await decode({ token: set.split(';')[0].split('=').slice(1).join('='), secret: SECRET })) as any;
    }

    it('a challenge this session passed clears the workspace', async () => {
        const cookie = await cookieFor({ mfaPendingTenantIds: ['t-beta'] });
        db.sessionPasses['sess-this'].push('t-beta');
        expect((await refreshed(cookie)).mfaPendingTenantIds).toEqual([]);
    });

    it('a challenge another session passed does not', async () => {
        const cookie = await cookieFor({ mfaPendingTenantIds: ['t-beta'] });
        db.sessionPasses['sess-other'].push('t-beta');
        expect((await refreshed(cookie)).mfaPendingTenantIds).toEqual(['t-beta']);
    });

    it('a session with no row clears nothing', async () => {
        const cookie = await cookieFor({ mfaPendingTenantIds: ['t-beta'], userSessionId: 'sess-gone' });
        db.sessionPasses['sess-this'].push('t-beta');
        expect((await refreshed(cookie)).mfaPendingTenantIds).toEqual(['t-beta']);
    });
});

describe('when the primary workspace changes during the session', () => {
    /** A refresh of the claims through the real `jwt` callback. */
    async function refresh(token: Record<string, unknown>) {
        return jwtCallback({ token: token as any, trigger: 'update' } as any);
    }

    it("the new primary keeps the code it still wanted, and the edge holds the session at its challenge", async () => {
        db.policies = { 't-beta': 'REQUIRED' };
        const signedIn: any = await signIn();
        expect(signedIn.tenantId).toBe('t-alpha');
        expect(signedIn.mfaPending).toBe(false);
        expect(signedIn.mfaPendingTenantIds).toEqual(['t-beta']);

        // The member loses `alpha`; `beta` becomes the primary.
        db.memberships = [BOTH_WORKSPACES[1]];
        const after: any = await refresh({ ...signedIn, userSessionId: 'sess-this' });
        expect(after.tenantId).toBe('t-beta');
        expect(after.mfaPending).toBe(true);
        expect(after.mfaPendingTenantIds).toEqual([]);

        const cookie = await cookieFor({ ...after, memberships: [MEMBERSHIPS[1]] });
        expect((await edge(cookie, '/t/beta/dashboard')).location).toMatch(/^\/t\/beta\/auth\/mfa/);
    });

    it('a new primary that asked for nothing, or whose code this session passed, is not held', async () => {
        db.policies = { 't-beta': 'REQUIRED' };
        const signedIn: any = await signIn();
        // This session passed beta's challenge before alpha was lost.
        db.sessionPasses['sess-this'] = ['t-beta'];
        const passed: any = await jwtCallback({ token: { ...signedIn, userSessionId: 'sess-this' } as any } as any);
        expect(passed.mfaPendingTenantIds).toEqual([]);

        db.memberships = [BOTH_WORKSPACES[1]];
        const after: any = await refresh(passed);
        expect(after.tenantId).toBe('t-beta');
        expect(after.mfaPending).toBe(false);
    });

    it("an unchanged primary keeps its own flag on a refresh", async () => {
        db.policies = { 't-alpha': 'REQUIRED' };
        const signedIn: any = await signIn();
        expect(signedIn.mfaPending).toBe(true);
        const after: any = await refresh({ ...signedIn, userSessionId: 'sess-this' });
        expect(after.tenantId).toBe('t-alpha');
        expect(after.mfaPending).toBe(true);
    });
});

describe('a read failure while checking a KNOWN pending challenge (#5306)', () => {
    it('leaves the primary pending on a fail-open workspace: a failed read is not a pass', async () => {
        db.policies = { 't-alpha': 'REQUIRED' };
        const signedIn: any = await signIn();
        expect(signedIn.mfaPending).toBe(true);
        expect(signedIn.mfaFailClosed).toBe(false);

        const prisma = jest.requireMock('@/lib/prisma').default;
        prisma.userSession.findUnique.mockRejectedValueOnce(new Error('pool exhausted'));
        const after: any = await jwtCallback({ token: { ...signedIn, userSessionId: 'sess-this' } as any } as any);
        expect(after.mfaPending).toBe(true);
        // #5587 (on main): the error is set for every tenant, not only fail-closed ones.
        expect(after.error).toBe('MfaDependencyFailure');
    });
});

describe('every sign-in owes a code, whatever the policies say (owner decision, 2026-12-22)', () => {
    const refresh = (token: Record<string, unknown>): Promise<any> =>
        jwtCallback({ token: token as any, trigger: 'update' } as any) as Promise<any>;

    beforeEach(() => {
        process.env.MFA_REQUIRED_FOR_EVERYONE = '1';
    });

    it('holds a sign-in whose workspaces all have MFA disabled, at the primary challenge only', async () => {
        const token: any = await signIn();
        expect(token.mfaPending).toBe(true);
        // One code per sign-in: the other workspaces go on asking by policy.
        expect(token.mfaPendingTenantIds).toEqual([]);
        const cookie = await cookieFor(token);
        expect((await edge(cookie, '/t/beta/dashboard')).location).toBe('/t/alpha/auth/mfa?next=%2Ft%2Fbeta%2Fdashboard');
        expect((await edge(cookie, '/api/t/alpha/controls')).status).toBe(403);
        expect((await edge(cookie, '/t/alpha/security/mfa')).location).toBeNull();
    });

    it.each(['google', 'azure-ad', 'credentials', 'sso-handoff'])('holds a %s sign-in the same', async (provider) => {
        const token: any = await jwtCallback({
            token: { sub: 'user-1', email: 'member@example.com' } as any,
            user: { id: 'user-1', email: 'member@example.com', ssoTenantId: 't-alpha' } as any,
            account: { provider, type: 'credentials', providerAccountId: 'user-1' } as any,
        } as any);
        expect(token.mfaPending).toBe(true);
    });

    it('is on when nothing is set, and holds even when the policy cannot be read', async () => {
        delete process.env.MFA_REQUIRED_FOR_EVERYONE;
        const prisma = jest.requireMock('@/lib/prisma').prisma;
        prisma.tenantSecuritySettings.findUnique.mockRejectedValueOnce(new Error('db down')); // flag read
        prisma.tenantSecuritySettings.findUnique.mockRejectedValueOnce(new Error('db down')); // policy read
        expect((await signIn()).mfaPending).toBe(true);
    });

    it("is lifted by this session's own pass, and not asked again", async () => {
        const signedIn: any = await signIn();
        db.sessionPasses['sess-this'] = ['t-alpha'];
        const after: any = await jwtCallback({ token: { ...signedIn, userSessionId: 'sess-this' } as any } as any);
        expect(after.mfaPending).toBe(false);

        // Losing the primary later does not ask a session that gave its code.
        db.memberships = [BOTH_WORKSPACES[1]];
        const moved = await refresh(after);
        expect(moved.tenantId).toBe('t-beta');
        expect(moved.mfaPending).toBe(false);
    });

    it('is not shed by losing the workspace whose code was owed', async () => {
        const signedIn: any = await signIn();
        db.memberships = [BOTH_WORKSPACES[1]];
        const after = await refresh({ ...signedIn, userSessionId: 'sess-this' });
        expect(after.tenantId).toBe('t-beta');
        expect(after.mfaPending).toBe(true);
    });

    it('asks a session that signed in with no workspace once it has one, a failed read included', async () => {
        db.memberships = [];
        const signedIn: any = await signIn();
        expect(signedIn.mfaPending).toBe(false);

        db.memberships = [BOTH_WORKSPACES[1]];
        const session = { ...signedIn, userSessionId: 'sess-this' };
        expect(await refresh(session)).toMatchObject({ tenantId: 't-beta', mfaPending: true });

        const prisma = jest.requireMock('@/lib/prisma').default;
        prisma.userSession.findUnique.mockRejectedValue(new Error('pool exhausted'));
        try {
            expect(await refresh(session)).toMatchObject({ tenantId: 't-beta', mfaPending: true });
        } finally {
            prisma.userSession.findUnique.mockImplementation(async ({ where }: any) =>
                db.sessionPasses[where.sessionId]
                    ? { userId: 'user-1', mfaPassedTenantIds: db.sessionPasses[where.sessionId] }
                    : null,
            );
        }
    });
});
