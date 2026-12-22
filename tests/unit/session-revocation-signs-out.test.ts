/* eslint-disable @typescript-eslint/no-explicit-any -- a Prisma double and a
 * NextAuth route-handler call shape; the file-level disable is this repo's
 * standard for the shape. */
/**
 * A revoked session is signed out (Islestone module HK; Islestone's Hardening
 * H1: "session revocation that actually signs out").
 *
 * `session-revocation.test.ts` and `session-revocation-api.test.ts` compare
 * version numbers written in the test, and the guard on the `jwt` callback
 * reads its source. None asks the application. This does: a cookie from a real
 * sign-in shape goes to the real `/api/auth/session` handler, through the real
 * `jwt` callback and the real session tracker, with only Prisma doubled.
 *
 *   - its row revoked, or past its end: no session, and the cookie is taken away;
 *   - the person's `sessionVersion` raised (revoke all, a password change): the same;
 *   - neither: the session stands, so the two above are not a broken handler.
 */
interface Row {
    id: string;
    revokedAt: Date | null;
    lastActiveAt: Date;
    expiresAt: Date;
}
const db: { row: Row | null; sessionVersion: number } = { row: null, sessionVersion: 1 };
jest.mock('@/lib/prisma', () => {
    const prisma = {
        userSession: {
            findUnique: jest.fn(async () => db.row),
            update: jest.fn(async () => ({})),
        },
        user: { findUnique: jest.fn(async () => ({ id: 'user-1', sessionVersion: db.sessionVersion, tenantMemberships: [], orgMemberships: [] })) },
        tenantIdentityProvider: { findMany: jest.fn(async () => []) },
    };
    return { __esModule: true, default: prisma, prisma };
});
// NextAuth's App Router handler reads the request through `next/headers`.
let currentRequest: { cookies: { getAll(): { name: string; value: string }[] }; headers: Headers } | null = null;
jest.mock('next/headers', () => ({
    cookies: async () => ({ getAll: () => currentRequest!.cookies.getAll() }),
    headers: async () => currentRequest!.headers,
}));

import { NextRequest } from 'next/server';
import { encode } from 'next-auth/jwt';

import { GET as nextAuthGet } from '@/app/api/auth/[...nextauth]/route';

const COOKIE = 'next-auth.session-token';
const ORIGIN = 'http://localhost:3000';
const HOUR = 3_600_000;

/** What the session route answers a cookie of this sign-in: who it is, and whether the cookie is taken away. */
async function askSession(): Promise<{ email: string | null; cookieTaken: boolean }> {
    const cookie = await encode({
        secret: process.env.AUTH_SECRET as string,
        token: {
            sub: 'user-1',
            userId: 'user-1',
            email: 'member@example.com',
            role: 'READER',
            tenantId: 'tenant-1',
            tenantSlug: 'acme',
            memberships: [{ slug: 'acme', role: 'READER', tenantId: 'tenant-1' }],
            orgMemberships: [],
            sessionVersion: 1,
            userSessionId: 'sess-1',
            // Last checked long ago, so the version is compared on this request.
            sessionVersionCheckedAt: 0,
        } as any,
    });
    const req = new NextRequest(`${ORIGIN}/api/auth/session`, { headers: { cookie: `${COOKIE}=${cookie}` } });
    currentRequest = req;
    const res: Response = await nextAuthGet(req, { params: Promise.resolve({ nextauth: ['session'] }) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { user?: { email?: string } } | null;
    const set = res.headers.getSetCookie().find((c) => c.startsWith(`${COOKIE}=`));
    return { email: body?.user?.email ?? null, cookieTaken: set !== undefined && set.startsWith(`${COOKIE}=;`) };
}

const SIGNED_OUT = { email: null, cookieTaken: true };

describe('a session that was revoked', () => {
    beforeAll(() => {
        process.env.NEXTAUTH_URL = ORIGIN;
    });
    beforeEach(() => {
        const now = Date.now();
        db.row = { id: 'row-1', revokedAt: null, lastActiveAt: new Date(now), expiresAt: new Date(now + HOUR) };
        db.sessionVersion = 1;
    });

    it('stands while nothing revoked it', async () => {
        expect(await askSession()).toEqual({ email: 'member@example.com', cookieTaken: false });
    });

    it('is signed out once its row is revoked', async () => {
        db.row!.revokedAt = new Date();
        expect(await askSession()).toEqual(SIGNED_OUT);
    });

    it('is signed out once its row is past its end', async () => {
        db.row!.expiresAt = new Date(Date.now() - 1_000);
        expect(await askSession()).toEqual(SIGNED_OUT);
    });

    it("is signed out once the person's sessions were all revoked", async () => {
        db.sessionVersion = 2;
        expect(await askSession()).toEqual(SIGNED_OUT);
    });
});
